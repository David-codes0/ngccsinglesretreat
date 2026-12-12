import { appOrigin, configuredApp } from './configured-app.js';

const env = process.env;
const demo = process.argv.includes('--demo');
const port = Number(env.PORT || 3000);
const app = configuredApp(env, { demo });
app.listen(port, demo ? '127.0.0.1' : env.HOST || '0.0.0.0', () => {
  console.log(`The Well${demo ? ' demo' : ''} is running at ${appOrigin(env, { demo })}`);
});
