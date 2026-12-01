// Run by scripts/suite-check.sh inside the identity container (node, stdin): the Admin Console's own modules ask every
// app for the connections of $CHECK_ORG, exactly as the Applications page does. Prints one line per tool.
const { suiteConnections } = await import('/app/src/admin/connections.ts');
const { applicationConnectionStates, reportingApps } = await import('/app/src/admin/connection-states.ts');
const tools = suiteConnections(process.env);
const { apps, skipped } = reportingApps(tools, process.env);
if (skipped.length) console.log(`FAIL not asked (no secret or address): ${skipped.join(', ')}`);
const states = await applicationConnectionStates({ tools, apps })(process.env.CHECK_ORG);
for (const [tool, state] of Object.entries(states)) console.log(`${state.kind === 'unavailable' ? 'FAIL' : 'ok  '} ${tool} ${state.kind}${state.reason ? ` (${state.reason})` : ''}`);
if (!apps.length || skipped.length || Object.values(states).some((s) => s.kind === 'unavailable')) process.exit(1);
