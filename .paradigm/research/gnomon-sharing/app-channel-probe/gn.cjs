const C=require('node:crypto'),{spawn}=require('node:child_process'),rl=require('node:readline');
const L=a=>Buffer.from(a.join('\n')),sha=b=>C.createHash('sha256').update(b).digest();
async function run(mode,evil){const p=spawn('./app',[mode]);const it=rl.createInterface({input:p.stdout})[Symbol.asyncIterator]();const get=async()=>JSON.parse((await it.next()).value);const put=o=>p.stdin.write(JSON.stringify(o)+'\n');
 const h=await get();const t0=performance.now();const e=C.createECDH('prime256v1');e.generateKeys();const se=e.getPublicKey('base64');
 const k=C.generateKeyPairSync('ed25519');const raw=k.publicKey.export({type:'spki',format:'der'}).subarray(-32);const kid='key:kernel-test',pin='cert:sha256:'+'ab'.repeat(32);
 const S=L(['gnomon:app-server:v1','gnomon-app:v1',h.protocols.join(','),mode,h.commit,se,kid,pin]);const sig=C.sign(null,S,k.privateKey);if(evil)sig[3]^=1;
 put({serverEphemeral:se,serverKeyId:kid,pin,serverPub:raw.toString('base64'),serverSig:sig.toString('base64')});
 const a=await get();if(a.fail)return {mode,evil,appRefused:a.fail};
 const commitOk=sha(L(['gnomon:app-commit:v1',mode,a.clientEphemeral,a.subject])).toString('base64')===h.commit;
 const A=L([mode==='pair'?'gnomon:app-pair:v1':'gnomon:app-auth:v1',sha(S).toString('hex'),a.clientEphemeral,a.subject]);
 const pt=Buffer.from(h.testPub,'base64');const pk=C.createPublicKey({key:Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200','hex'),pt]),format:'der',type:'spki'});
 const sigOk=C.verify('sha256',A,pk,Buffer.from(a.sig,'base64'));
 const ss=e.computeSecret(Buffer.from(a.clientEphemeral,'base64')),K=(i,n)=>Buffer.from(C.hkdfSync('sha256',ss,sha(A),'gnomon:app-keys:v1\n'+i,n));
 const up=K('app-to-gnomon',32),down=K('gnomon-to-app',32),code=String(K('code',8).readBigUInt64BE()%1000000n).padStart(6,'0');
 const N=c=>{const b=Buffer.alloc(12);b.writeBigUInt64BE(BigInt(c),4);return b};
 const seal=(s,c)=>{const x=C.createCipheriv('aes-256-gcm',down,N(c));return Buffer.concat([x.update(s),x.final(),x.getAuthTag()]).toString('base64')};
 const open=(s,c)=>{const d=Buffer.from(s,'base64'),x=C.createDecipheriv('aes-256-gcm',up,N(c));x.setAuthTag(d.subarray(-16));try{return Buffer.concat([x.update(d.subarray(0,-16)),x.final()]).toString()}catch{return 'refused'}};
 put({frames:[seal('{"state":"waiting"}',0),seal('naïve ✓',1)]});const r=await get();const ms=performance.now()-t0;
 return {mode,commitOk,sigOk,codesMatch:r.code===code,appRead:r.got,appWrongCounter:r.wrongCounter,appChangedBit:r.changedBit,gnomonRead:r.frames.map(open),gnomonWrongCounter:open(r.frames[1],0),secretBytes:ss.length,ms:+ms.toFixed(1)}}
(async()=>{console.log('node',process.version);console.log(await run('pair'));console.log(await run('auth'));console.log(await run('pair',true));
 let ok=0,n=300;const jobs=[];for(let b=0;b<n;b+=10){for(const r of await Promise.all(Array.from({length:10},(_,i)=>run(i%2?'pair':'auth'))))ok+=r.commitOk&&r.sigOk&&r.codesMatch&&r.appRead[1]==='naïve ✓'&&r.gnomonRead[1]==='héllo ✓'&&r.secretBytes===32}
 console.log('random keys, all correct:',ok,'of',n);
 const big=JSON.stringify(Array.from({length:256},(_,i)=>({alias:'s_'+'x'.repeat(26),project:{alias:'p_'+'x'.repeat(26),label:'project '+i},title:'a session title '+i,agent:'claude',branch:'feat/x',state:'idle',changedAt:'2026-12-25T00:00:00Z'}))),key=C.randomBytes(32);const t=performance.now();for(let i=0;i<200;i++){const x=C.createCipheriv('aes-256-gcm',key,C.randomBytes(12));Buffer.concat([x.update(big),x.final(),x.getAuthTag()]).toString('base64')}
 console.log('encrypt 256 sessions',big.length,'bytes, ms each',((performance.now()-t)/200).toFixed(3))})();
