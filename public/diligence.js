// One request per file avoids Worker subrequest limits and buffering a company's
// entire archive in memory. Only a completed download gets a manifest.
const button = document.querySelector('#diligence');
const statusLine = document.querySelector('#progress');
if (!window.showDirectoryPicker) {
  button.disabled = true;
  statusLine.textContent = 'Open in desktop Chrome over HTTPS or localhost to export a folder.';
}
button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const parent = await window.showDirectoryPicker({ mode: 'readwrite' });
    const root = await parent.getDirectoryHandle('SumoShares-' + crypto.randomUUID(), { create: true });
    const docs = await root.getDirectoryHandle('documents', { create: true });
    async function save(dir, name, body) {
      const handle = await dir.getFileHandle(name, { create: true });
      const stream = await handle.createWritable();
      await body.pipeTo(stream);
    }
    async function load(url, options) {
      const response = await fetch(url, { ...options, cache: 'no-store', redirect: 'error' });
      if (!response.ok) throw new Error('Could not download ' + url);
      return response;
    }
    statusLine.textContent = 'Preparing ledger…';
    const data = await (await load('/admin/readiness/diligence', { method: 'POST' })).json();
    let done = 0;
    for (const doc of data.documents) {
      statusLine.textContent = 'Saving file ' + (done + 1) + ' of ' + data.documents.length;
      const file = await load('/doc/' + doc.id);
      await save(docs, doc.path, file.body);
      done++;
    }
    await save(root, 'ledger.json', new Blob([JSON.stringify(data, null, 2)]).stream());
    statusLine.textContent = 'Saved ledger and ' + done + ' files in ' + root.name + '.';
  } catch (error) {
    statusLine.textContent =
      error.name === 'AbortError'
        ? 'Export canceled.'
        : 'Incomplete export. ' + error.message + '. Check your access and retry.';
  } finally {
    button.disabled = false;
  }
});
