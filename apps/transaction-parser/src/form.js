// Editing the input or lookup options invalidates the previous report.
const form = document.getElementById('transaction-form');
const report = document.getElementById('transaction-report');
const lookup = form?.elements.namedItem('lookup');
const settings = document.getElementById('rpc-settings');
const network = form?.elements.namedItem('network');
const rpcUrl = form?.elements.namedItem('rpc_url');
function updateLookup() {
  if (settings) settings.hidden = !lookup.checked;
  if (rpcUrl) rpcUrl.placeholder = network.selectedOptions[0].dataset.rpc;
}
lookup?.addEventListener('change', updateLookup);
network?.addEventListener('change', updateLookup);
updateLookup();
form?.addEventListener('input', () => {
  if (report) report.hidden = true;
});
