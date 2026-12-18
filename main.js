const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const dotenv = require('dotenv');
const { parseRailMLDldFile } = require('./dld-xml-stream');

let oracleDb = null;
let oracleInitialized = false;
let readRequestCounter = 0;
const pendingReadChunkAcks = new Map();
const pendingDldBatchAcks = new Map();

let mainWindow;

function loadEnvironmentVariables() {
  const envCandidates = [];

  // electron-builder portable sets this to the folder containing the launcher EXE.
  const portableExeDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableExeDir) {
    envCandidates.push(path.join(portableExeDir, '.env'));
  }

  envCandidates.push(
    path.join(__dirname, '.env'),
    path.join(process.cwd(), '.env')
  );

  if (app.isPackaged) {
    envCandidates.unshift(
      path.join(path.dirname(process.execPath), '.env'),
      path.join(process.resourcesPath, '.env')
    );
  }

  const seen = new Set();
  for (const envPath of envCandidates) {
    if (!envPath || seen.has(envPath)) {
      continue;
    }
    seen.add(envPath);

    if (!envPath || !fs.existsSync(envPath)) {
      continue;
    }

    dotenv.config({ path: envPath });
    process.env.DOTENV_LOADED_FROM = envPath;
    return envPath;
  }

  return null;
}

function resolveOracleClientLibDir() {
  const configuredDir = (process.env.ORACLE_CLIENT_LIB_DIR || '').trim();
  const bundledDir = app.isPackaged
    ? path.join(process.resourcesPath, 'oracle-client')
    : path.join(__dirname, 'oracle-client');

  const candidates = [];
  if (configuredDir) {
    candidates.push(configuredDir);
  }
  candidates.push(bundledDir);

  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }

    if (fs.existsSync(path.join(candidate, 'oci.dll'))) {
      return candidate;
    }
  }

  return configuredDir || null;
}

function shouldUseThickMode() {
  const mode = String(process.env.ORACLE_USE_THICK || '').trim().toLowerCase();
  if (mode === 'true') {
    return true;
  }
  if (mode === 'false') {
    return false;
  }

  // Auto-enable Thick mode when bundled/external OCI is detectable.
  return Boolean(resolveOracleClientLibDir());
}

function getOracleRuntimeStatus() {
  const configuredModeRaw = String(process.env.ORACLE_USE_THICK || '').trim();
  const configuredMode = configuredModeRaw ? configuredModeRaw.toLowerCase() : 'auto';
  const configuredLibDir = (process.env.ORACLE_CLIENT_LIB_DIR || '').trim() || null;
  const bundledDir = app.isPackaged
    ? path.join(process.resourcesPath, 'oracle-client')
    : path.join(__dirname, 'oracle-client');
  const bundledOciPath = path.join(bundledDir, 'oci.dll');
  const bundledOciDetected = fs.existsSync(bundledOciPath);
  const effectiveUseThick = shouldUseThickMode();
  const resolvedLibDir = resolveOracleClientLibDir();

  return {
    packaged: app.isPackaged,
    envLoadedFrom: process.env.DOTENV_LOADED_FROM || null,
    oracleUseThickConfigured: configuredMode,
    oracleModeEffective: effectiveUseThick ? 'thick' : 'thin',
    configuredLibDir,
    resolvedLibDir: resolvedLibDir || null,
    bundledClientDir: bundledDir,
    bundledOciDetected,
    bundledOciPath
  };
}

function createWindow() {
  // Create the browser window
  mainWindow = new BrowserWindow({
    width: 900,
    height: 600,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      enableRemoteModule: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // Load the app
  mainWindow.loadFile('index.html');

  // Open the DevTools in development
  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools();
  }
}

// This method will be called when Electron has finished initialization
app.whenReady().then(createWindow);

// Quit when all windows are closed
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

function getOracleDb() {
  if (!oracleDb) {
    // Lazy-load so the app can still run without Oracle client setup.
    oracleDb = require('oracledb');
  }

  if (!oracleInitialized) {
    const useThickMode = shouldUseThickMode();
    if (useThickMode) {
      const libDir = resolveOracleClientLibDir();
      if (libDir) {
        oracleDb.initOracleClient({ libDir });
      } else {
        oracleDb.initOracleClient();
      }
    }
    oracleInitialized = true;
  }

  return oracleDb;
}

loadEnvironmentVariables();

function mapOracleTimetableRows(rows) {
  if (!Array.isArray(rows)) {
    return [];
  }

  return rows
    .map((row, index) => {
      const rowData = row || {};
      const description = rowData.description || rowData.DESCRIPTION || rowData.name || rowData.NAME;
      const id = rowData.id || rowData.ID || description;

      if (!id) {
        return null;
      }

      return {
        id: String(id),
        label: description ? String(description) : String(id),
        index: index
      };
    })
    .filter(Boolean);
}

// Handle file selection
ipcMain.handle('select-railml-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'RailML Files', extensions: ['railml', 'xml'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  
  return result;
});

// Handle XSD file selection
ipcMain.handle('select-xsd-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'XSD Schema Files', extensions: ['xsd'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  
  return result;
});

// Handle mapping configuration file selection
ipcMain.handle('select-mapping-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'Mapping Files', extensions: ['csv', 'txt'] },
      { name: 'CSV Files', extensions: ['csv'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  
  return result;
});

ipcMain.handle('compare-intermediate-nodes', async (_event, trips) => {
  if (!Array.isArray(trips) || trips.length === 0) {
    return { success: false, message: 'At least one trip is required for comparison.' };
  }

  try {
    const requestUrl = new URL('http://10.219.36.18:8001/compare');
    requestUrl.searchParams.set('_timestamp', String(Date.now()));
    const response = await fetch(requestUrl, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache'
      },
      body: JSON.stringify(trips)
    });
    const data = await response.json();

    if (!response.ok) {
      return {
        success: false,
        message: data?.detail ? JSON.stringify(data.detail) : `Comparison service returned HTTP ${response.status}.`
      };
    }

    return { success: true, data, receivedAt: new Date().toISOString() };
  } catch (error) {
    return { success: false, message: `Unable to call comparison service: ${error.message}` };
  }
});

// Handle timetable list retrieval from Oracle
ipcMain.handle('list-timetables-from-oracle', async () => {
  let connection;

  try {
    const user = process.env.ORACLE_USER;
    const password = process.env.ORACLE_PASSWORD;
    const connectString = process.env.ORACLE_CONNECTION_STRING;

    if (!user || !password || !connectString) {
      return {
        success: false,
        timetables: [],
        message: 'Missing Oracle env vars: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECTION_STRING'
      };
    }

    const timetableQuery = "select description from timetables where start_date > sysdate and description not like '%TEST%' and description not like '%DNU%' order by start_date";

    const oracledb = getOracleDb();
    connection = await oracledb.getConnection({ user, password, connectString });

    const result = await connection.execute(timetableQuery, [], {
      outFormat: oracledb.OUT_FORMAT_OBJECT
    });

    return {
      success: true,
      timetables: mapOracleTimetableRows(result.rows)
    };
  } catch (error) {
    let message = error.message;
    if (message.includes('NJS-116')) {
      message = 'Oracle Thin mode cannot use this DB account (NJS-116). Enable Thick mode with ORACLE_USE_THICK=true and set ORACLE_CLIENT_LIB_DIR to your Oracle Instant Client path.';
    } else if (message.includes('DPI-1047')) {
      message = 'Oracle Thick mode could not load Instant Client. Bundle the full x64 Oracle Instant Client into the app\'s oracle-client folder or set ORACLE_CLIENT_LIB_DIR to a matching x64 client folder.';
    }

    return {
      success: false,
      timetables: [],
      message: message
    };
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeError) {
        console.warn('Oracle connection close error:', closeError.message);
      }
    }
  }
});

ipcMain.handle('get-node-rnn-map', async (event, payload = {}) => {
  let connection;

  try {
    const user = process.env.ORACLE_USER;
    const password = process.env.ORACLE_PASSWORD;
    const connectString = process.env.ORACLE_CONNECTION_STRING;

    if (!user || !password || !connectString) {
      return {
        success: false,
        rnnByShortName: {},
        message: 'Missing Oracle env vars: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECTION_STRING'
      };
    }

    const timetableDescription = String(payload.timetableDescription || '').trim();
    const shortNames = Array.isArray(payload.shortNames) ? payload.shortNames : [];
    const normalizedShortNames = [...new Set(shortNames
      .map((name) => String(name || '').trim())
      .filter(Boolean))];

    if (!timetableDescription || normalizedShortNames.length === 0) {
      return {
        success: true,
        rnnByShortName: {}
      };
    }

    const oracledb = getOracleDb();
    connection = await oracledb.getConnection({ user, password, connectString });

    const nodeQuery = `
      select rnn from (
        select TO_CHAR(rownum, 'FM0000') rnn, short_name from (
          select nd.node_id, nd.short_name
          from rtdev.node nd, rtdev.timetables tbl
          where tbl.pgy_id = nd.project_geography_id
            and UPPER(TRIM(tbl.description)) = UPPER(TRIM(:timetableDescription))
          order by node_id
        )
      )
      where UPPER(TRIM(short_name)) = UPPER(TRIM(:shortName))
    `;

    const rnnByShortName = {};
    for (const shortName of normalizedShortNames) {
      const result = await connection.execute(
        nodeQuery,
        { timetableDescription, shortName },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );

      const firstRow = Array.isArray(result.rows) && result.rows.length > 0 ? result.rows[0] : null;
      const rnn = firstRow ? (firstRow.rnn || firstRow.RNN || null) : null;
      if (rnn) {
        rnnByShortName[shortName] = String(rnn);
      }
    }

    return {
      success: true,
      rnnByShortName
    };
  } catch (error) {
    return {
      success: false,
      rnnByShortName: {},
      message: error.message
    };
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeError) {
        console.warn('Oracle connection close error:', closeError.message);
      }
    }
  }
});

ipcMain.handle('get-days-of-operations-ref', async (event, payload = {}) => {
  let connection;

  try {
    const user = process.env.ORACLE_USER;
    const password = process.env.ORACLE_PASSWORD;
    const connectString = process.env.ORACLE_CONNECTION_STRING;

    if (!user || !password || !connectString) {
      return {
        success: false,
        dopRef: null,
        message: 'Missing Oracle env vars: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECTION_STRING'
      };
    }

    const code = String(payload.code || '').trim();
    const loadAll = payload.code === undefined;
    if (!code && !loadAll) {
      return {
        success: true,
        dopRef: null
      };
    }

    const oracledb = getOracleDb();
    connection = await oracledb.getConnection({ user, password, connectString });

    const query = loadAll ? `
      select code, dop_ref
      from rtdev.days_of_operations
    ` : `
      select dop_ref
      from rtdev.days_of_operations
      where code = :code
    `;

    const result = await connection.execute(
      query,
      loadAll ? {} : { code },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    if (loadAll) {
      const data = (result.rows || []).map((row) => {
        const rawDopRef = row.dop_ref ?? row.DOP_REF ?? null;
        return {
          code: String(row.code ?? row.CODE ?? '').trim(),
          dopRef: rawDopRef === null ? null : String(rawDopRef).padStart(3, '0')
        };
      });
      return { success: true, data };
    }

    const firstRow = Array.isArray(result.rows) && result.rows.length > 0 ? result.rows[0] : null;
    const rawDopRef = firstRow ? (firstRow.dop_ref || firstRow.DOP_REF || null) : null;
    const dopRef = rawDopRef === null ? null : String(rawDopRef).padStart(3, '0');

    return {
      success: true,
      dopRef
    };
  } catch (error) {
    return {
      success: false,
      dopRef: null,
      message: error.message
    };
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeError) {
        console.warn('Oracle connection close error:', closeError.message);
      }
    }
  }
});

ipcMain.handle('get-node-number-ref', async () => {
  let connection;

  try {
    const user = process.env.ORACLE_USER;
    const password = process.env.ORACLE_PASSWORD;
    const connectString = process.env.ORACLE_CONNECTION_STRING;
    
    if (!user || !password || !connectString) {
      return {
        success: false,
        data: [],
        message: 'Missing Oracle env vars: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECTION_STRING'
      };
    }
    
    const oracledb = getOracleDb();
    
    connection = await oracledb.getConnection({user, password,  connectString});
    
    const query = `SELECT
        TO_CHAR(ROWNUM, 'FM0000') AS rnn,
        short_name
        FROM (
        SELECT
        nd.node_id,
        nd.short_name
        FROM rtdev.node nd
        WHERE nd.project_geography_id = 4307
        ORDER BY nd.node_id)`;
    
    const result = await connection.execute(query, [], {outFormat: oracledb.OUT_FORMAT_OBJECT});
    
    return {
      success: true,
      data: (result.rows || []).map((row) => ({
        RNN: String(row.RNN ?? row.rnn ?? ''),
        SHORT_NAME: row.SHORT_NAME ?? row.short_name ?? null
      }))
    };
  
  } catch (error) {
  return {
    success: false,
    data: [],
    message: error.message
    };
    
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeError) {
          console.warn('Oracle connection close error:', closeError.message);
      }
    }
  }
});

ipcMain.handle('get-train-car-speed-band', async () => {
  let connection;

  try {
    const user = process.env.ORACLE_USER;
    const password = process.env.ORACLE_PASSWORD;
    const connectString = process.env.ORACLE_CONNECTION_STRING;

    if (!user || !password || !connectString) {
      return {
        success: false,
        data: [],
        message: 'Missing Oracle env vars: ORACLE_USER, ORACLE_PASSWORD, ORACLE_CONNECTION_STRING'
      };
    }

    const oracledb = getOracleDb();
    connection = await oracledb.getConnection({ user, password, connectString });

    const query = `
      select dld_speed_band, dld_code
      from rtdev.train_car
      where project_geography_id = 4427
    `;
    const result = await connection.execute(query, [], { outFormat: oracledb.OUT_FORMAT_OBJECT });

    return {
      success: true,
      data: (result.rows || []).map((row) => ({
        dldSpeedBand: row.DLD_SPEED_BAND ?? row.dld_speed_band ?? null,
        dldCode: row.DLD_CODE ?? row.dld_code ?? null
      }))
    };
  } catch (error) {
    return {
      success: false,
      data: [],
      message: error.message
    };
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (closeError) {
        console.warn('Oracle connection close error:', closeError.message);
      }
    }
  }
});

// Handle save Excel dialog
ipcMain.handle('save-excel-file', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    filters: [
      { name: 'Excel Files', extensions: ['xlsx'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    defaultPath: 'railml_dataset.xlsx'
  });
  
  return result;
});

// Handle save JSON dialog  
ipcMain.handle('save-json-file', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    filters: [
      { name: 'JSON Files', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    defaultPath: 'railml_dataset.json'
  });
  
  return result;
});

// Handle save CSV dialog
ipcMain.handle('save-csv-file', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    filters: [
      { name: 'CSV Files', extensions: ['csv'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    defaultPath: 'railml_dataset.csv'
  });
  
  return result;
});

// Handle file reading
ipcMain.on('ack-read-file-chunk', (event, { requestId, sequence }) => {
  const ackKey = `${event.sender.id}:${requestId}:${sequence}`;
  const acknowledge = pendingReadChunkAcks.get(ackKey);
  if (acknowledge) {
    pendingReadChunkAcks.delete(ackKey);
    acknowledge();
  }
});

ipcMain.handle('read-file', async (event, filePath) => {
  const { size } = await fs.promises.stat(filePath);
  const requestId = `${event.sender.id}-${Date.now()}-${++readRequestCounter}`;
  const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  const decoder = new (require('string_decoder').StringDecoder)('utf8');
  let bytesRead = 0;
  let lastProgressAt = 0;
  let sequence = 0;

  const reportProgress = () => {
    if (!event.sender.isDestroyed()) {
      event.sender.send('read-file-progress', { filePath, bytesRead, totalBytes: size });
    }
  };

  const sendChunk = async (chunk) => {
    if (!chunk || event.sender.isDestroyed()) {
      return;
    }

    const chunkSequence = sequence++;
    const ackKey = `${event.sender.id}:${requestId}:${chunkSequence}`;
    await new Promise((resolve) => {
      pendingReadChunkAcks.set(ackKey, resolve);
      event.sender.send('read-file-chunk', {
        requestId,
        sequence: chunkSequence,
        filePath,
        chunk
      });
    });
  };

  try {
    for await (const buffer of stream) {
      bytesRead += buffer.length;
      await sendChunk(decoder.write(buffer));

      const now = Date.now();
      if (now - lastProgressAt >= 100) {
        reportProgress();
        lastProgressAt = now;
      }
    }

    await sendChunk(decoder.end());
    reportProgress();
    return { totalBytes: size };
  } catch (error) {
    stream.destroy();
    throw error;
  }
});

ipcMain.handle('get-file-size', async (event, filePath) => {
  const { size } = await fs.promises.stat(filePath);
  return { size };
});

ipcMain.on('ack-railml-dld-batch', (event, { requestId, batchId }) => {
  const ackKey = `${event.sender.id}:${requestId}:${batchId}`;
  const acknowledge = pendingDldBatchAcks.get(ackKey);
  if (acknowledge) {
    pendingDldBatchAcks.delete(ackKey);
    acknowledge();
  }
});

ipcMain.handle('parse-railml-dld', async (event, { filePath, timetableIndex, requestId }) => {
  let batchId = 0;
  return parseRailMLDldFile(filePath, {
    timetableIndex,
    onProgress: (progress) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('railml-dld-progress', { requestId, ...progress });
      }
    },
    onBatch: (records) => new Promise((resolve, reject) => {
      if (event.sender.isDestroyed()) {
        reject(new Error('The application window closed while reading the RailML file.'));
        return;
      }

      const currentBatchId = batchId++;
      const ackKey = `${event.sender.id}:${requestId}:${currentBatchId}`;
      pendingDldBatchAcks.set(ackKey, resolve);
      event.sender.send('railml-dld-batch', { requestId, batchId: currentBatchId, records });
    })
  });
});

// Handle get downloads path
ipcMain.handle('get-downloads-path', () => {
  return app.getPath('downloads');
});

// Handle save DLD file dialog
ipcMain.handle('save-dld-file', async () => {
  const downloadsPath = app.getPath('downloads');
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: path.join(downloadsPath, 'identifiers.dld'),
    filters: [
      { name: 'DLD Files', extensions: ['dld'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  return result;
});

// Handle file writing
ipcMain.handle('write-file', async (event, filePath, data) => {
  try {
    fs.writeFileSync(filePath, data, 'utf8');
    return true;
  } catch (error) {
    throw error;
  }
});

// Handle Excel file writing
ipcMain.handle('write-excel-file', async (event, filePath, worksheetData) => {
  try {
    const workbook = new ExcelJS.Workbook();
    
    // Add each worksheet from the provided data
    Object.keys(worksheetData).forEach(sheetName => {
      const worksheet = workbook.addWorksheet(sheetName);
      const data = worksheetData[sheetName];
      
      if (data && data.length > 0) {
        // Add headers
        const headers = Object.keys(data[0]);
        worksheet.addRow(headers);
        
        // Add data rows
        data.forEach(row => {
          const values = headers.map(header => row[header] || '');
          worksheet.addRow(values);
        });
        
        // Auto-fit columns
        headers.forEach((header, index) => {
          const column = worksheet.getColumn(index + 1);
          column.width = Math.min(50, Math.max(10, (header ? header.length : 10) + 5));
        });
        
        // Style the header row
        const headerRow = worksheet.getRow(1);
        headerRow.font = { bold: true };
        headerRow.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE0E0E0' }
        };
      }
    });
    
    // Write the file
    await workbook.xlsx.writeFile(filePath);
    return true;
  } catch (error) {
    throw error;
  }
});

// Handle JSON file writing
ipcMain.handle('write-json-file', async (event, filePath, data) => {
  try {
    const jsonString = JSON.stringify(data, null, 2);
    fs.writeFileSync(filePath, jsonString, 'utf8');
    return true;
  } catch (error) {
    throw error;
  }
});

// Handle CSV file writing
ipcMain.handle('write-csv-file', async (event, filePath, data) => {
  try {
    if (!data || data.length === 0) {
      fs.writeFileSync(filePath, '', 'utf8');
      return true;
    }

    const headers = Object.keys(data[0]);
    const csvContent = [
      headers.join(','), // Header row
      ...data.map(row => 
        headers.map(header => {
          const cell = row[header] || '';
          // Escape commas, quotes, and newlines
          if (cell.toString().includes(',') || cell.toString().includes('"') || cell.toString().includes('\n')) {
            return '"' + cell.toString().replace(/"/g, '""') + '"';
          }
          return cell.toString();
        }).join(',')
      )
    ].join('\n');

    fs.writeFileSync(filePath, csvContent, 'utf8');
    return true;
  } catch (error) {
    throw error;
  }
});

ipcMain.handle('get-oracle-runtime-status', async () => {
  try {
    return {
      success: true,
      status: getOracleRuntimeStatus()
    };
  } catch (error) {
    return {
      success: false,
      message: error.message
    };
  }
});