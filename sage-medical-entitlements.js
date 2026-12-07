export function calculateClaims(claims, allocations, rules) {
  const allocationsByClaim = new Map();
  for (const allocation of allocations) {
    if (!allocationsByClaim.has(allocation.claimId))
      allocationsByClaim.set(allocation.claimId, []);
    allocationsByClaim.get(allocation.claimId).push(allocation);
  }

  const sharedUsage = new Map();
  const individualUsage = new Map();
  const incompleteServices = new Map();
  const unassignedSharedClaims = new Map();
  const knownBills = new Map();
  return claims.map(claim => {
    const lines = allocationsByClaim.get(claim.id) || [];
    const bill = claim.billCents === null ? null : Number(claim.billCents);
    const allocated = lines.reduce((total, line) => total + Number(line.amountCents), 0);
    const version = rules.find(item => item.serviceId === claim.serviceId && item.effectiveDate <= claim.date);
    const rule = version?.active === false ? undefined : version;
    const recordedNames = [claim.name1, claim.name2, claim.name3, claim.name4, claim.name5].filter(Boolean);
    const reasons = [];
    if (!claim.payrollLinked) reasons.push('Awaiting payroll-linked Sage claim');
    if (!rule) reasons.push(version ? 'Entitlement inactive on the claim date' : 'No entitlement rule for the claim date');
    const fullyAllocated = Number.isSafeInteger(bill) && bill > 0 && allocated === bill;
    if (!fullyAllocated)
      reasons.push(recordedNames.length ? 'Allocate the full medical bill' : 'Beneficiary missing');
    const serviceId = claim.serviceId;
    const blockingClaimId = rule ? incompleteServices.get(serviceId) ??
      (rule.scope === 'beneficiary' ? unassignedSharedClaims.get(serviceId) : undefined) : undefined;
    if (blockingClaimId !== undefined) reasons.push('Review earlier claims for this service first');

    let unallocatedExcessCents;
    if (rule && claim.payrollLinked) {
      if (rule.scope === 'employee' && blockingClaimId === undefined &&
          !fullyAllocated && Number.isSafeInteger(bill) && bill > 0) {
        const used = sharedUsage.get(serviceId) || 0;
        const covered = rule.limitCents === null ? bill : Math.min(bill, Math.max(0, Number(rule.limitCents) - used));
        sharedUsage.set(serviceId, used + covered);
        if (!unassignedSharedClaims.has(serviceId)) unassignedSharedClaims.set(serviceId, claim.id);
        unallocatedExcessCents = bill - covered;
      } else if ((!fullyAllocated || blockingClaimId !== undefined) && !incompleteServices.has(serviceId)) {
        incompleteServices.set(serviceId, blockingClaimId ?? claim.id);
      }
    }

    // Prior allocated bills establish minimum usage when the cap and its scope have stayed consistent.
    const consistentPool = rule && rules.every(version =>
      version.serviceId !== rule.serviceId || version.effectiveDate > claim.date ||
      (version.scope === rule.scope && version.limitCents === rule.limitCents));

    return {
      ...claim, billCents: bill, recordedNames, rule, reasons, blockingClaimId, unallocatedExcessCents,
      lines: lines.map(line => {
        const amountCents = Number(line.amountCents);
        const base = { ...line, amountCents, reviewedCents: line.reviewedCents === null ? null : Number(line.reviewedCents) };
        if (rule && claim.payrollLinked && fullyAllocated) {
          const key = rule.scope === 'employee' ? String(claim.serviceId) : claim.serviceId + ':' + line.beneficiaryId;
          const priorBills = knownBills.get(key) || 0;
          if (rule.limitCents !== null && blockingClaimId !== undefined) {
            const remainingAtMost = Math.max(0, Number(rule.limitCents) - (consistentPool ? priorBills : 0));
            base.minimumExcessCents = Math.max(0, amountCents - remainingAtMost);
          }
          knownBills.set(key, priorBills + amountCents);
        }
        const fullBillIsExcess = base.minimumExcessCents === amountCents;
        if (reasons.length && !fullBillIsExcess) return base;

        const sharedKey = claim.serviceId;
        const individualKey = sharedKey + ':' + line.beneficiaryId;
        const shared = sharedUsage.get(sharedKey) || 0;
        const individual = individualUsage.get(individualKey) || 0;
        const priorUsage = rule.scope === 'employee' ? shared : individual;
        const remaining = rule.limitCents === null ? amountCents : Math.max(0, Number(rule.limitCents) - priorUsage);
        const usedCents = fullBillIsExcess ? 0 : Math.min(amountCents, remaining);
        const excessCents = amountCents - usedCents;
        const calculatedCents = Number((BigInt(excessCents) * BigInt(rule.employeeShareBps) + 5000n) / 10000n);
        sharedUsage.set(sharedKey, shared + usedCents);
        individualUsage.set(individualKey, individual + usedCents);

        const calculationKey = [rule.effectiveDate, rule.scope, rule.limitCents, rule.employeeShareBps,
          amountCents, usedCents, excessCents].join(':');
        return { ...base, usedCents, excessCents, calculatedCents, calculationKey,
          ready: base.reviewedCents !== null && base.reviewedKey === calculationKey };
      })
    };
  });
}
