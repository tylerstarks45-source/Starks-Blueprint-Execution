import controlAgentSource from '../../../desktop/control-agent/agent.mjs?raw';

export const controlAgentFileName = 'starks-control-agent.mjs';

export function downloadControlAgent() {
  const blob = new Blob([controlAgentSource], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = controlAgentFileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
