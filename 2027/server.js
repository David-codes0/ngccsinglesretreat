import express from 'express';
import { configuredApp } from './server/configured-app.js';

export const config = { maxDuration: 45 };

// Vercel's Express entry point. The platform owns the HTTP listener.
export default configuredApp(process.env, { app: express() });
