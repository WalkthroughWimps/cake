// Read-only preflight. Reports configuration presence; never prints secret values.
import { access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const checks=[];
const check=(name,ok,detail,required=true)=>checks.push({name,ok:!!ok,detail,required});
check('Production mode',process.env.NODE_ENV==='production','Set NODE_ENV=production on the host.');
let originOK=false;
try { const origin=new URL(process.env.PUBLIC_ORIGIN);originOK=origin.protocol==='https:'&&origin.origin===process.env.PUBLIC_ORIGIN&&!origin.hostname.endsWith('.example'); }catch{}
check('Public HTTPS origin',originOK,'Set PUBLIC_ORIGIN to the exact HTTPS origin without a path or trailing slash.');
check('Persistent private storage',!!process.env.DATA_DIR,'Set DATA_DIR to the private persistent directory on the chosen host.');
const dir=path.resolve(process.env.DATA_DIR||path.join(root,'.data'));
try { await access(path.join(dir,'admin-password.json'));check('Administrator passphrase',true,''); }
catch { check('Administrator passphrase',false,'Run npm run admin:password using the same DATA_DIR as the server.'); }
const email=!!process.env.RESEND_API_KEY&&!!process.env.ORDER_EMAIL_FROM&&!process.env.ORDER_EMAIL_FROM.includes('.example');
check('Outgoing email',email,'If email is wanted, configure a verified Resend sender and RESEND_API_KEY, then save studio recipients in the app.',!!(process.env.RESEND_API_KEY||process.env.ORDER_EMAIL_FROM));
check('Incoming email',!!process.env.ORDER_REPLY_DOMAIN&&!process.env.ORDER_REPLY_DOMAIN.endsWith('.example')&&!!process.env.RESEND_WEBHOOK_SECRET,'If email replies are wanted, configure the reply subdomain, MX records, and signed Resend webhook.',!!(process.env.ORDER_REPLY_DOMAIN||process.env.RESEND_WEBHOOK_SECRET));
const smsAny=['TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_FROM'].some(key=>!!process.env[key]);
if(smsAny)check('Optional outgoing SMS',['TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_FROM'].every(key=>!!process.env[key]),'Set all three Twilio variables if SMS is enabled.');
for(const {name,ok,detail,required}of checks)console.log(`${ok?'READY':required?'NEEDS INPUT':'OPTIONAL SETUP'}: ${name}${!ok?' — '+detail:''}`);
console.log('Still verify on the selected host: HTTPS proxy and access controls, backup restoration, retention policy, provider delivery, and physical-phone/accessibility checks.');
console.log('This check does not connect to providers, send messages, change files, or deploy.');
if(checks.some(item=>item.required&&!item.ok))process.exitCode=1;
