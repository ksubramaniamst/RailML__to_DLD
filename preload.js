const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  selectRailMLFile: () => ipcRenderer.invoke('select-railml-file'),
  selectXsdFile: () => ipcRenderer.invoke('select-xsd-file'),
  selectMappingFile: () => ipcRenderer.invoke('select-mapping-file'),
  compareIntermediateNodes: (trips) => ipcRenderer.invoke('compare-intermediate-nodes', trips),
  listTimetablesFromOracle: () => ipcRenderer.invoke('list-timetables-from-oracle'),
  getNodeRnnMap: (timetableDescription, shortNames) => ipcRenderer.invoke('get-node-rnn-map', { timetableDescription, shortNames }),
  getNodeNumberRef: () => ipcRenderer.invoke('get-node-number-ref'),
  getTrainCarSpeedBand: () => ipcRenderer.invoke('get-train-car-speed-band'),
  getDaysOfOperationsRef: (code) => ipcRenderer.invoke('get-days-of-operations-ref', { code }),
  getOracleRuntimeStatus: () => ipcRenderer.invoke('get-oracle-runtime-status'),
  saveCsvFile: () => ipcRenderer.invoke('save-csv-file'),
  saveExcelFile: () => ipcRenderer.invoke('save-excel-file'),
  saveJsonFile: () => ipcRenderer.invoke('save-json-file'),
  getFileSize: (filePath) => ipcRenderer.invoke('get-file-size', filePath),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  parseRailMLDldFile: (filePath, timetableIndex, requestId) => ipcRenderer.invoke('parse-railml-dld', { filePath, timetableIndex, requestId }),
  onRailMLDldBatch: (callback) => {
    const listener = (_event, batch) => callback(batch);
    ipcRenderer.on('railml-dld-batch', listener);
    return () => ipcRenderer.removeListener('railml-dld-batch', listener);
  },
  acknowledgeRailMLDldBatch: (requestId, batchId) => {
    ipcRenderer.send('ack-railml-dld-batch', { requestId, batchId });
  },
  onRailMLDldProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('railml-dld-progress', listener);
    return () => ipcRenderer.removeListener('railml-dld-progress', listener);
  },
  onReadFileChunk: (callback) => {
    const listener = (_event, chunk) => callback(chunk);
    ipcRenderer.on('read-file-chunk', listener);
    return () => ipcRenderer.removeListener('read-file-chunk', listener);
  },
  acknowledgeReadFileChunk: (requestId, sequence) => {
    ipcRenderer.send('ack-read-file-chunk', { requestId, sequence });
  },
  onReadFileProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('read-file-progress', listener);
    return () => ipcRenderer.removeListener('read-file-progress', listener);
  },
  writeFile: (filePath, data) => ipcRenderer.invoke('write-file', filePath, data),
  writeExcelFile: (filePath, worksheetData) => ipcRenderer.invoke('write-excel-file', filePath, worksheetData),
  writeJsonFile: (filePath, data) => ipcRenderer.invoke('write-json-file', filePath, data),
  writeCsvFile: (filePath, data) => ipcRenderer.invoke('write-csv-file', filePath, data),
  getDownloadsPath: () => ipcRenderer.invoke('get-downloads-path'),
  saveDldFile: () => ipcRenderer.invoke('save-dld-file')
});