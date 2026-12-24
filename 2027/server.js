import express from 'express';
import { createApp } from './server/app.js';
import { configuredApp } from './server/configured-app.js';

export const config = { maxDuration: 45 };

function start() {
  try {
    return configuredApp(process.env, { app: express() });
  } catch (error) {
    // Keep the site up with registration and payments switched off; the reason is in the function logs.
    console.error('Configuration error, starting with registration and payments disabled:', error);
    return createApp({ app: express() });
  }
}

// Vercel's Express entry point. The platform owns the HTTP listener.
export default start();
