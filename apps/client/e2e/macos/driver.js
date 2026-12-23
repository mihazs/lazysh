// Runs in the real app page of a disposable CI desktop only: evaluates what check-device.py sends and answers with the result.
const AsyncFunction = (async () => {}).constructor;
for (;;) {
  const script = await (await fetch('/drive/next')).text();
  let answer;
  try { answer = {value: await new AsyncFunction(script)()}; } catch (error) { answer = {error: String(error)}; }
  await fetch('/drive/reply', {method: 'POST', body: JSON.stringify(answer)});
}
