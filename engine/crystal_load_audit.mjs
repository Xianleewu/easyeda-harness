// Static checks for two external load capacitors on a crystal oscillator.
// Internal capacitance belongs on each pin. The stray term is the equivalent
// capacitance across the crystal. Neither frequency nor startup is inferred.
export function auditCrystalLoad(profile,{components,nets,ground}){
 const {branches,targetPf,frequencyMHz,temperatureSwingK}=profile;
 const positive=n=>Number.isFinite(n)&&n>0;
 const nonnegative=n=>Number.isFinite(n)&&n>=0;
 const present=s=>typeof s==='string'&&s.trim().length>0;
 if(!positive(targetPf)||!positive(frequencyMHz)||!nonnegative(temperatureSwingK)||
   !present(ground)||!Array.isArray(branches)||branches.length!==2||
   new Set(branches.map(b=>b.ref)).size!==2||new Set(branches.map(b=>b.net)).size!==2)
   throw Error('Expected two distinct crystal load branches and explicit conditions');
 const findings=[];
 const rows=branches.map(b=>{
   const {ref,net,internalPf,capPf,tolerancePct,voltageRating,voltagePeak,ppmPerK,source}=b;
   if(![source,net,ref].every(present)||net===ground||![voltageRating,capPf,voltagePeak].every(positive)||
     ![internalPf,ppmPerK,tolerancePct].every(nonnegative))
     throw Error('Invalid crystal load data for '+ref);
   const matches=components.filter(c=>c.designator===ref);
   if(matches.length!==1)throw Error('Missing or duplicate crystal load '+ref);
   const [c]=matches,at=[c.x,c.y];
   if(!at.every(Number.isFinite))throw Error('Missing component position '+ref);
   const actual=c.pins.map(p=>nets[ref]?.[p.num]);
   if(actual.length!==2||!actual.includes(net)||!actual.includes(ground))
     findings.push({kind:'wrong-load-branch',ref,at,expected:[net,ground],actual});
   if(voltagePeak>voltageRating)findings.push({kind:'load-voltage-rating',ref,at,voltagePeak,voltageRating});
   const d=tolerancePct/100,t=ppmPerK*temperatureSwingK*1e-6;
   if(d>=1||t>=1)throw Error('Nonpositive lower capacitance for '+ref);
   const maxPf=capPf*(1+d)*(1+t),minPf=capPf*(1-d)*(1-t);
   const rmsMilliamp=2*Math.PI*frequencyMHz*maxPf*voltagePeak/Math.SQRT2/1000;
   return {ref,at,minPf,maxPf,rmsMilliamp,
     low:minPf+internalPf,nominal:capPf+internalPf,high:maxPf+internalPf,internalPf};
 });
 const residual=key=>{
   const [a,b]=rows.map(row=>row[key]);
   return targetPf-(a+b===0?0:a*b/(a+b));
 };
 const requiredStrayPf={min:residual('high'),nominal:residual('nominal'),max:residual('low')};
 const externalOmittedStrayPf=residual('internalPf');
 if(requiredStrayPf.max<0)findings.push({kind:'excess-load-capacitance',refs:rows.map(r=>r.ref),requiredStrayPf});
 return {findings,branches:rows,requiredStrayPf,externalOmittedStrayPf};
}
