import {publicEncrypt,constants} from 'node:crypto';
import {writeFileSync} from 'node:fs';
const publicKey="-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAxRAKr3qmUmQRr7/ONxjO\nmkEvEC9GJFoDkOsElIT2YBPGCHpfTbC4zdja7TTNPyeeOX3c9brgYanXuif94UK8\ncGDHzgbHhtdSCTiIvO/Fd4lp2VZ+UZwTGKgBdyOMHBg713IRUwik4/NEIeuqr/bT\nAVlLRXc/R74FeeTh6naO4nT+qRJ67aESk9CR53d3h3Z10TWcjdFoxDNPlViXH1a3\n4ZoOot16e3YbvrbcDmtnwfGq0y+u07NBHSRmHxss6IkkGfrY/+MuV+b7COVWWPgd\nAcJQHDzBjkEm8VGZVsqOpOZTclQgBpdpWQU8oNRSQ7epIL8DtqNyOeNbWC98NWb2\n2ON9TR4o/Q5kEVsJDlvbr0DMpBg54hIOIBGJ63kTvwSNCFYuTk/f1hHIFT878CxG\nOwSiTLF+p5JLgJSQFyc/mQx3P264PFLLsGp4wFx/b+tfIxFJ30EbsYWJ9GcsVhV1\nmu08SVsWck7itvl+9PecD1IXvqjDMjLTyy4P71hJgtlDAgMBAAE=\n-----END PUBLIC KEY-----\n";
const secret=process.env.WRAPPED_SESSION_SECRET;
if(!secret||secret.length<32||Buffer.byteLength(secret)>318)throw Error('Production session secret unavailable or unexpected length');
const encrypted=publicEncrypt({key:publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(secret));
writeFileSync("assets/session-recovery-1c706265-b7fa-482c-a680-7275a6bd09db.json",JSON.stringify({algorithm:'RSA-OAEP-SHA256',ciphertext:encrypted.toString('base64')}));
console.log('Encrypted migration artifact prepared.');
