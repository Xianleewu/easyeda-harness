export function evaluateInstall({nodeMajor,dependenciesOk,bridge=null,offline=false}={}){
	const checks=[
		{id:'node',pass:Number(nodeMajor)>=20,detail:`Node ${nodeMajor ?? 'unknown'} (requires >=20)`},
		{id:'dependencies',pass:dependenciesOk===true,detail:dependenciesOk===true?'npm dependencies resolve':'run npm ci'},
	];
	if(!offline){
		const connected=['desktop-mcp','gateway-mcp'].includes(bridge?.service);
		checks.push({id:'mcp',pass:connected,detail:connected?bridge.service:'MCP transport unavailable'});
		checks.push({id:'eda',pass:bridge?.edaConnected===true&&Number(bridge?.edaWindowCount)>0,
			detail:bridge?.edaConnected===true?`${bridge.edaWindowCount} EasyEDA window(s) connected`:'open an editor session or connect the extension'});
	}
	return{pass:checks.every(check=>check.pass),checks};
}
