import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import MedicalClaims from './MedicalClaims.jsx';
import './styles.css';

const isMedicalClaims = window.location.pathname.replace(/\/$/, '').endsWith('/medical-claims');
if (isMedicalClaims) document.title = 'Medical claims | Sage People';
createRoot(document.getElementById('root')).render(isMedicalClaims ? <MedicalClaims /> : <App />);
