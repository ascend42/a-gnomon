const C=require('node:crypto'),{execFileSync}=require('node:child_process');const bin=process.argv[2];
const a=C.createECDH('prime256v1');a.generateKeys();const priv=k=>Buffer.concat([Buffer.alloc(32),k.getPrivateKey()]).subarray(-32).toString('base64');
const L=[],want=[];let n=0;while(L.length<5){const b=C.createECDH('prime256v1');b.generateKeys();n++;const s=b.computeSecret(a.getPublicKey());if(s[0]===0){L.push(priv(a)+' '+b.getPublicKey('base64'));want.push(Buffer.from(C.hkdfSync('sha256',s,'salt','i',32)).toString('base64')+(s.length===32?'':' SHORT'))}}
const off=Buffer.from(a.getPublicKey());off[64]^=1;L.push(priv(a)+' '+off.toString('base64'));let nodeOff='accepted';try{a.computeSecret(off)}catch{nodeOff='refused'}
const odd={'stray character':'QUJD*RA==','missing padding':'QUJDRA','spare bits set':'QUJDRB==','url alphabet':'-_8='};for(const v of Object.values(odd))L.push('b64 '+v);
const out=execFileSync(bin,{input:L.join('\n')+'\n'}).toString().trim().split('\n');
console.log('secret starting with zero:',want.filter((w,i)=>w===out[i]).length,'of 5 agree (from',n,'keys)');console.log('off-curve point: node',nodeOff,'| CryptoKit',out[5]);
Object.entries(odd).forEach(([k,v],i)=>console.log('base64,',k+': node',v.length&&Buffer.from(v,'base64').length?'accepted':'refused','| Swift',out[6+i],'| canonical check',Buffer.from(v,'base64').toString('base64')===v?'accepted':'refused'));
