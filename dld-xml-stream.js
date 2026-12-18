const fs = require('fs');
const { StringDecoder } = require('string_decoder');
const { SaxesParser } = require('saxes');

const batchSizeLimit = 1024 * 1024;
const timetableCollections = new Set([
  'baseItineraries',
  'itineraries',
  'operationalTrains',
  'operationalConnections',
  'validities',
  'categories'
]);
const baseItineraryChildren = {
  baseItinerary: new Set(['baseItineraryPoint']),
  baseItineraryPoint: new Set(['times', 'stop', 'pass', 'trackRef', 'followupSections']),
  times: new Set(['arrival', 'departure']),
  arrival: new Set(['time']),
  departure: new Set(['time']),
  stop: new Set(['isCommercial', 'isOperationalRU', 'elementType']),
  pass: new Set(['isCommercial', 'isOperationalRU', 'elementType']),
  isCommercial: new Set(['elementType']),
  isOperationalRU: new Set(['elementType']),
  followupSections: new Set(['followupSection']),
  followupSection: new Set(['travelledDistance'])
};
const operationalTrainChildren = {
  operationalTrain: new Set(['operationalTrainVariant']),
  operationalTrainVariant: new Set(['identifiers', 'operationalTrainSection', 'isLtpVariant', 'notes']),
  identifiers: new Set(['identifier']),
  identifier: new Set(),
  operationalTrainSection: new Set(['additionalStopInfos', 'operationalTrainSectionPart', 'categoryRefs']),
  additionalStopInfos: new Set(['additionalStopInfo']),
  additionalStopInfo: new Set(['activities', 'notes']),
  activities: new Set(['activityOther']),
  activityOther: new Set(['activity']),
  activity: new Set(['name']),
  name: new Set(),
  notes: new Set(['note']),
  note: new Set(['text', 'range']),
  text: new Set(),
  range: new Set(),
  operationalTrainSectionPart: new Set(['formationInformation']),
  formationInformation: new Set(),
  categoryRefs: new Set(['categoryRef']),
  categoryRef: new Set(),
  isLtpVariant: new Set()
};
const operationalConnectionChildren = {
  operationalConnection: new Set(['connectionData', 'connector', 'feeder']),
  connectionData: new Set(['connector', 'feeder']),
  connector: new Set(['operationalTrainReference', 'externalTrainReference']),
  feeder: new Set(['operationalTrainReference', 'externalTrainReference']),
  externalTrainReference: new Set(['stop', 'train', 'times']),
  stop: new Set(['locationRef']),
  train: new Set(['externalTrainNumber']),
  times: new Set(['arrival', 'departure']),
  arrival: new Set(),
  departure: new Set(),
  locationRef: new Set(),
  externalTrainNumber: new Set(),
  operationalTrainReference: new Set()
};
const formationChildren = {
  formations: new Set(['formation']),
  formation: new Set(['designator', 'trainOrder']),
  designator: new Set(['entry']),
  trainOrder: new Set(),
  entry: new Set()
};

async function parseRailMLDldFile(filePath, options = {}) {
  const { size } = await fs.promises.stat(filePath);
  const timetableIndex = Math.max(0, Number(options.timetableIndex) || 0);
  const onBatch = options.onBatch || (async () => {});
  const onProgress = options.onProgress || (() => {});
  const parser = new SaxesParser({ xmlns: false });
  const decoder = new StringDecoder('utf8');
  const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
  const path = [];
  const counts = {};
  let batch = {};
  let batchBytes = 0;
  let parseError = null;
  let timetableCount = 0;
  let selectedTimetable = false;
  let selectedTimetableMetadata = null;
  let activeCollection = null;
  let capture = null;
  let lastProgressAt = 0;

  const flushBatch = async () => {
    if (batchBytes === 0) {
      return;
    }

    const records = batch;
    batch = {};
    batchBytes = 0;
    await onBatch(records);
  };

  const addRecord = (dataKey, record, collectionName = null) => {
    if (collectionName === 'baseItineraries') {
      const points = [];
      for (const point of record.baseItineraryPoint || []) {
        const stop = point.stop?.[0];
        const pass = point.pass?.[0];
        let travelledDistance = 0;
        let hasTravelledDistance = false;

        for (const followupSection of point.followupSections?.[0]?.followupSection || []) {
          const distance = Number.parseFloat(followupSection.travelledDistance);
          if (Number.isFinite(distance)) {
            travelledDistance += distance;
            hasTravelledDistance = true;
          }
        }

        points.push(
          point.id || null,
          point.routingCode || null,
          point.locationRef || null,
          point.times?.[0]?.arrival?.[0]?.time || null,
          point.times?.[0]?.departure?.[0]?.time || null,
          stop?.elementType || (pass ? 'pass' : null),
          point.trackRef?.[0]?.ref || null,
          stop?.isCommercial?.[0]?.elementType || stop?.isOperationalRU?.[0]?.elementType || null,
          hasTravelledDistance ? travelledDistance : null
        );
      }
      record = { id: record.id, dldPoints: points };
    }

    if (!batch[dataKey]) {
      batch[dataKey] = [];
    }
    batch[dataKey].push(record);
    batchBytes += Buffer.byteLength(JSON.stringify(record), 'utf8');
    counts[dataKey] = (counts[dataKey] || 0) + 1;

    if (collectionName) {
      activeCollection.globalIndex += 1;
      record.globalIndex = activeCollection.globalIndex - 1;
    }
  };

  const startCapture = (tag, dataKey, collectionName = null) => {
    const node = {};
    if (collectionName === 'baseItineraries'
        && ['stop', 'pass', 'isCommercial', 'isOperationalRU'].includes(tag.name)) {
      node.elementType = tag.name;
    }
    for (const [attributeName, value] of Object.entries(tag.attributes || {})) {
      node[attributeName] = value;
    }
    capture = {
      dataKey,
      collectionName,
      rootDepth: path.length,
      frames: [{ name: tag.name, node, text: '' }],
      skippedDepth: null
    };
  };

  const shouldKeepCapturedChild = (collectionName, parentName, childName) => {
    const allowedChildrenByCollection = {
      baseItineraries: baseItineraryChildren,
      operationalTrains: operationalTrainChildren,
      operationalConnections: operationalConnectionChildren,
      formations: formationChildren
    };
    const allowedChildren = allowedChildrenByCollection[collectionName]?.[parentName];
    return !allowedChildren || allowedChildren.has(childName);
  };

  parser.on('error', (error) => {
    parseError = error;
  });

  parser.on('opentag', (tag) => {
    const parentName = path[path.length - 1];
    const openingDepth = path.length;

    for (const [attributeName, value] of Object.entries(tag.attributes || {})) {
      if (attributeName.toLowerCase() === 'id') {
        if (!batch.idLookup) {
          batch.idLookup = [];
        }
        batch.idLookup.push([value, value]);
        batchBytes += Buffer.byteLength(value, 'utf8') * 2;
      }
    }

    if (tag.name === 'timetable') {
      selectedTimetable = timetableCount === timetableIndex;
      if (selectedTimetable) {
        selectedTimetableMetadata = { ...tag.attributes };
      }
      timetableCount += 1;
    }

    if (capture) {
      if (capture.skippedDepth !== null) {
        path.push(tag.name);
        return;
      }

      const parentFrame = capture.frames[capture.frames.length - 1];
        if (capture.collectionName
          && !shouldKeepCapturedChild(capture.collectionName, parentFrame.name, tag.name)) {
        capture.skippedDepth = openingDepth;
        path.push(tag.name);
        return;
      }

      const node = {};
      if (capture.collectionName === 'baseItineraries'
          && ['stop', 'pass', 'isCommercial', 'isOperationalRU'].includes(tag.name)) {
        node.elementType = tag.name;
      }
      for (const [attributeName, value] of Object.entries(tag.attributes || {})) {
        node[attributeName] = value;
      }
      if (!Array.isArray(parentFrame.node[tag.name])) {
        parentFrame.node[tag.name] = [];
      }
      parentFrame.node[tag.name].push(node);
      capture.frames.push({ name: tag.name, node, text: '' });
      path.push(tag.name);
      return;
    }

    if (activeCollection && openingDepth === activeCollection.depth + 1) {
      startCapture(tag, tag.name, activeCollection.name);
      path.push(tag.name);
      return;
    }

    if (selectedTimetable && parentName === 'timetable' && timetableCollections.has(tag.name)) {
      activeCollection = {
        name: tag.name,
        depth: openingDepth,
        globalIndex: 0,
        typeCounts: {}
      };
    } else if (tag.name === 'functionalInfrastructure' && parentName === 'infrastructure') {
      startCapture(tag, 'functionalInfrastructure');
    } else if (tag.name === 'operationalPoints' && parentName === 'infrastructure') {
      startCapture(tag, 'operationalPoints');
    } else if (tag.name === 'projects' && ['common', 'timetable'].includes(parentName)) {
      startCapture(tag, 'projects');
    } else if (tag.name === 'formations' && ['rollingstock', 'timetable'].includes(parentName)) {
      startCapture(tag, 'formations');
    }

    path.push(tag.name);
  });

  parser.on('text', (text) => {
    if (capture && capture.skippedDepth === null && capture.frames.length > 0) {
      capture.frames[capture.frames.length - 1].text += text;
    }
  });

  parser.on('cdata', (text) => {
    if (capture && capture.skippedDepth === null && capture.frames.length > 0) {
      capture.frames[capture.frames.length - 1].text += text;
    }
  });

  parser.on('closetag', (tag) => {
    const closingName = typeof tag === 'string' ? tag : tag.name;
    const closingDepth = path.length - 1;

    if (capture?.skippedDepth !== null && capture?.skippedDepth === closingDepth) {
      capture.skippedDepth = null;
    } else if (capture && capture.skippedDepth === null) {
      const frame = capture.frames.pop();
      const text = frame.text.trim();
      if (text) {
        frame.node.textContent = text;
      }

      if (capture.frames.length === 0) {
        addRecord(capture.dataKey, frame.node, capture.collectionName);
        capture = null;
      }
    }

    if (activeCollection && activeCollection.depth === closingDepth && closingName === activeCollection.name) {
      activeCollection = null;
    }
    if (closingName === 'timetable') {
      selectedTimetable = false;
    }
    path.pop();
  });

  let bytesRead = 0;
  for await (const buffer of stream) {
    bytesRead += buffer.length;
    parser.write(decoder.write(buffer));
    if (parseError) {
      throw parseError;
    }
    if (batchBytes >= batchSizeLimit) {
      await flushBatch();
    }
    const now = Date.now();
    if (now - lastProgressAt >= 100 || bytesRead >= size) {
      onProgress({ bytesRead, totalBytes: size });
      lastProgressAt = now;
    }
  }

  parser.write(decoder.end());
  parser.close();
  if (parseError) {
    throw parseError;
  }
  await flushBatch();

  if (timetableCount === 0) {
    throw new Error('No timetable element was found in the RailML file.');
  }
  if (!counts.operationalTrain) {
    throw new Error(`No operational trains were found in timetable ${timetableIndex + 1}.`);
  }

  return { counts, timetableCount, selectedTimetable: selectedTimetableMetadata, totalBytes: size };
}

module.exports = { parseRailMLDldFile };