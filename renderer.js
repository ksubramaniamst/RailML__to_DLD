class RailMLToDatasetConverter {
    static LARGE_DLD_FILE_SIZE = 64 * 1024 * 1024;

    constructor() {
        this.selectedFilePath = null;
        this.selectedXsdPath = null;
        this.selectedMappingPath = null;
        this.xsdSchema = null;
        this.xmlDataset = null;
        this.mappingRules = new Map();
        this.fieldMappings = new Map();
        this.pathMappings = new Map();
        // Cross-reference resolution system
        this.idIndex = new Map(); // Maps ID values to their elements
        this.referenceIndex = new Map(); // Maps reference attributes to their source elements
        this.resolvedReferences = new Map(); // Cache for resolved references
        this.maxReferenceDepth = 5; // Maximum depth for recursive reference resolution
        this.selectedFileMetadata = null;
        this.selectedTimetableIndex = 0;
        this.selectedTimetableId = null;
        this.selectedTimetableType = 'SWTT';
        this.setupEventListeners();
        this.refreshOracleRuntimeStatus();
        
        // Define the main parent elements based on the actual timetable3.xsd schema
        this.mainParentElements = [
            'timetableScenarios',
            'validities',
            'categories', 
            'baseItineraries',
            'itineraries',
            'operationalTrains',
            'commercialTrains',
            'commercialSchedulings',
            'commercialConnections',
            'connectionTransferTimes',
            'passengerTextInfos',
            'announcements',
            'transportServices'
        ];
    }

    setupEventListeners() {
        document.getElementById('selectFileBtn').addEventListener('click', () => {
            this.selectFile();
        });

        document.getElementById('selectXsdBtn').addEventListener('click', () => {
            this.selectXsdFile();
        });

        document.getElementById('selectMappingBtn').addEventListener('click', () => {
            this.selectMappingFile();
        });

        const timetableSelect = document.getElementById('timetableSelect');
        if (timetableSelect) {
            timetableSelect.addEventListener('change', (event) => {
                const selectedOption = event.target.options[event.target.selectedIndex];
                const optionIndex = parseInt(selectedOption?.getAttribute('data-index') || event.target.value, 10);
                this.selectedTimetableIndex = Number.isNaN(optionIndex) ? 0 : optionIndex;
                this.selectedTimetableId = selectedOption?.getAttribute('data-timetable-id') || selectedOption?.value || null;
            });
        }

        const timetableTypeInputs = document.querySelectorAll('input[name="timetableType"]');
        timetableTypeInputs.forEach((input) => {
            input.addEventListener('change', async (event) => {
                if (!event.target.checked) {
                    return;
                }

                this.selectedTimetableType = event.target.value || 'SWTT';
                if (this.selectedFilePath) {
                    await this.loadTimetableOptions();
                }
            });
        });

        document.getElementById('createDatasetBtn').addEventListener('click', () => {
            this.createDataset();
        });

        document.getElementById('createDatasetV203Btn').addEventListener('click', () => {
            this.createDataset('02.03');
        });

        document.getElementById('exportToExcelBtn').addEventListener('click', () => {
            this.exportToExcel();
        });

        document.getElementById('exportToJsonBtn').addEventListener('click', () => {
            this.exportToJson();
        });

        document.getElementById('exportToCsvBtn').addEventListener('click', () => {
            this.exportToCsv();
        });
    }

    async selectFile() {
        try {
            const result = await window.electronAPI.selectRailMLFile();
            
            if (!result.canceled && result.filePaths.length > 0) {
                this.selectedFilePath = result.filePaths[0];
                this.selectedFileMetadata = this.parseRailMLFilename(this.selectedFilePath);
                this.displaySelectedFile();

                if (!this.selectedFileMetadata.isValid) {
                    this.selectedTimetableIndex = 0;
                    this.selectedTimetableId = null;
                    const timetableSelect = document.getElementById('timetableSelect');
                    if (timetableSelect) {
                        timetableSelect.disabled = true;
                        timetableSelect.innerHTML = '<option value="">Select a valid RailML file first</option>';
                    }
                    document.getElementById('createDatasetBtn').disabled = true;
                    document.getElementById('createDatasetV203Btn').disabled = true;
                    this.showError(`Invalid file name format: ${this.selectedFileMetadata.error}`);
                    return;
                }

                this.clearResultMessage();
                await this.loadTimetableOptions();
                document.getElementById('createDatasetBtn').disabled = false;
                document.getElementById('createDatasetV203Btn').disabled = false;
            }
        } catch (error) {
            this.showError('Error selecting file: ' + error.message);
        }
    }

    parseRailMLFilename(filePath) {
        const fileName = filePath.split(/[\\\/]/).pop() || '';
        if (/^(?:TS|OT|PP)/i.test(fileName)) {
            return {
                isValid: true,
                fileName,
                filenameValidationSkipped: true
            };
        }

        const pattern = /^TP\s+WK(\d{2})\s+(\d{4})\s+(\d{2})\s*\((\d{1,2})\s+(\d{1,2})\)(?:\s|\.|$)/i;
        const match = fileName.match(pattern);

        if (!match) {
            return {
                isValid: false,
                fileName,
                error: 'Expected format like "TP WK20 2025 11 (17 21) ...xml", or a filename starting with TS, OT, or PP.'
            };
        }

        const [, weekNumberText, yearText, monthText, startDayText, endDayText] = match;
        const weekNumber = parseInt(weekNumberText, 10);
        const year = parseInt(yearText, 10);
        const month = parseInt(monthText, 10);
        const startDay = parseInt(startDayText, 10);
        const endDay = parseInt(endDayText, 10);

        if (month < 1 || month > 12) {
            return {
                isValid: false,
                fileName,
                error: `Month must be between 01 and 12. Received ${monthText}.`
            };
        }

        const startDate = new Date(year, month - 1, startDay);
        if (
            Number.isNaN(startDate.getTime()) ||
            startDate.getFullYear() !== year ||
            startDate.getMonth() !== month - 1 ||
            startDate.getDate() !== startDay
        ) {
            return {
                isValid: false,
                fileName,
                error: `Start date ${startDayText}/${monthText}/${yearText} is not a valid calendar date.`
            };
        }

        const endMonthOffset = endDay < startDay ? 1 : 0;
        const endDate = new Date(year, month - 1 + endMonthOffset, endDay);
        if (
            Number.isNaN(endDate.getTime()) ||
            endDate.getDate() !== endDay
        ) {
            return {
                isValid: false,
                fileName,
                error: `End date ${endDayText} does not produce a valid calendar date.`
            };
        }

        const formatDate = (date) => date.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        });

        return {
            isValid: true,
            fileName,
            weekNumber,
            year,
            month,
            startDay,
            endDay,
            startDate,
            endDate,
            spansNextMonth: endMonthOffset === 1,
            startDateLabel: formatDate(startDate),
            endDateLabel: formatDate(endDate)
        };
    }

    async loadTimetableOptions() {
        const timetableSelect = document.getElementById('timetableSelect');
        if (!timetableSelect) {
            return;
        }

        timetableSelect.innerHTML = '';
        this.selectedTimetableIndex = 0;
        this.selectedTimetableId = null;

        if (!this.selectedFilePath) {
            timetableSelect.disabled = true;
            timetableSelect.innerHTML = '<option value="">Select a RailML file first</option>';
            return;
        }

        try {
            const { size } = await window.electronAPI.getFileSize(this.selectedFilePath);
            if (size >= RailMLToDatasetConverter.LARGE_DLD_FILE_SIZE) {
                const option = document.createElement('option');
                option.value = '0';
                option.textContent = 'Large file mode (first timetable)';
                option.setAttribute('data-index', '0');
                option.setAttribute('data-timetable-id', '');
                timetableSelect.appendChild(option);
                timetableSelect.disabled = true;
                this.selectedTimetableIndex = 0;
                this.selectedTimetableId = null;
                await this.refreshOracleRuntimeStatus();
                return;
            }

            const xmlContent = await window.electronAPI.readFile(this.selectedFilePath);
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(xmlContent, 'text/xml');

            if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
                throw new Error('Invalid XML file');
            }

            const timetableElements = Array.from(xmlDoc.querySelectorAll('timetable'));
            if (timetableElements.length === 0) {
                timetableSelect.disabled = true;
                timetableSelect.innerHTML = '<option value="">No timetable found</option>';
                return;
            }

            const selectedType = this.selectedTimetableType || 'SWTT';
            const indexedTimetables = timetableElements.map((node, index) => ({ node, index }));
            const filteredIndexedTimetables = indexedTimetables.filter((entry) => this.matchesTimetableType(entry.node, selectedType));

            const timetableIndexById = new Map();
            indexedTimetables.forEach(({ node, index }) => {
                const timetableId = node.getAttribute('id');
                if (timetableId) {
                    timetableIndexById.set(timetableId, index);
                }
            });

            let loadedFromOracle = false;
            if (window.electronAPI.listTimetablesFromOracle) {
                try {
                    const dbResult = await window.electronAPI.listTimetablesFromOracle();
                    if (dbResult && dbResult.success && Array.isArray(dbResult.timetables) && dbResult.timetables.length > 0) {
                        const filteredDbTimetables = dbResult.timetables.filter((timetable) => this.matchesTimetableType(timetable, selectedType));

                        filteredDbTimetables.forEach((timetable, idx) => {
                            const option = document.createElement('option');
                            const timetableId = timetable.id || '';
                            const mappedIndex = timetableIndexById.has(timetableId) ? timetableIndexById.get(timetableId) : idx;

                            option.value = timetableId || String(mappedIndex);
                            option.textContent = timetable.label || timetableId || `Timetable ${idx + 1}`;
                            option.setAttribute('data-index', String(mappedIndex));
                            option.setAttribute('data-timetable-id', timetableId);
                            timetableSelect.appendChild(option);
                        });
                        loadedFromOracle = filteredDbTimetables.length > 0;
                    } else if (dbResult && dbResult.message) {
                        console.warn('Oracle timetable load skipped:', dbResult.message);
                        const errorOption = document.createElement('option');
                        errorOption.value = '';
                        errorOption.textContent = `Oracle query failed: ${dbResult.message}`;
                        timetableSelect.appendChild(errorOption);
                    }
                } catch (dbError) {
                    console.warn('Oracle timetable load error:', dbError.message);
                }
            }

            await this.refreshOracleRuntimeStatus();

            if (!loadedFromOracle) {
                filteredIndexedTimetables.forEach(({ node: timetableNode, index }) => {
                    const option = document.createElement('option');
                    const timetableId = timetableNode.getAttribute('id') || '';

                    option.value = timetableId || String(index);
                    option.textContent = timetableId
                        ? `Timetable ${index + 1} (${timetableId})`
                        : `Timetable ${index + 1}`;
                    option.setAttribute('data-index', String(index));
                    option.setAttribute('data-timetable-id', timetableId);

                    timetableSelect.appendChild(option);
                });
            }

            if (timetableSelect.options.length === 0) {
                timetableSelect.disabled = true;
                timetableSelect.innerHTML = `<option value="">No ${selectedType} timetable found</option>`;
                return;
            }

            timetableSelect.disabled = false;
            timetableSelect.selectedIndex = 0;
            const firstOption = timetableSelect.options[0];
            this.selectedTimetableIndex = parseInt(firstOption?.getAttribute('data-index') || '0', 10) || 0;
            this.selectedTimetableId = firstOption?.getAttribute('data-timetable-id') || firstOption?.value || null;
        } catch (error) {
            timetableSelect.disabled = true;
            timetableSelect.innerHTML = '<option value="">Unable to read timetable list</option>';
            console.warn('Error loading timetable options:', error.message);
            await this.refreshOracleRuntimeStatus();
        }
    }

    matchesTimetableType(source, timetableType) {
        const selectedType = String(timetableType || '').toUpperCase();
        if (!selectedType) {
            return true;
        }

        let candidateText = '';
        if (source instanceof Element) {
            candidateText = [
                source.getAttribute('id') || '',
                source.getAttribute('name') || '',
                source.getAttribute('description') || ''
            ].join(' ').toUpperCase();
        } else {
            const sourceId = String(source?.id || '').toUpperCase();
            const sourceLabel = String(source?.label || '').toUpperCase();
            candidateText = `${sourceId} ${sourceLabel}`;
        }

        const swttMarkers = ['SWTT', 'OT', 'TS'];
        const isSwtt = swttMarkers.some((marker) => candidateText.includes(marker));

        if (selectedType === 'SWTT') {
            return isSwtt;
        }

        if (selectedType === 'DWTT') {
            return !isSwtt;
        }

        return candidateText.includes(selectedType);
    }

    async refreshOracleRuntimeStatus() {
        const summaryElement = document.getElementById('oracleStatusSummary');
        const detailsElement = document.getElementById('oracleStatusDetails');
        if (!summaryElement || !detailsElement) {
            return;
        }

        if (!window.electronAPI.getOracleRuntimeStatus) {
            summaryElement.textContent = 'Oracle status unavailable in this build.';
            detailsElement.textContent = 'The preload bridge does not expose runtime diagnostics.';
            return;
        }

        try {
            const statusResult = await window.electronAPI.getOracleRuntimeStatus();
            if (!statusResult || !statusResult.success || !statusResult.status) {
                summaryElement.textContent = 'Unable to read Oracle runtime status.';
                detailsElement.textContent = statusResult?.message || 'Unknown runtime status error.';
                return;
            }

            const status = statusResult.status;
            const source = status.packaged ? 'Packaged EXE' : 'Dev run';
            summaryElement.textContent = `Mode: ${String(status.oracleModeEffective || '').toUpperCase()} | Source: ${source}`;

            const lines = [
                `Environment loaded from: ${status.envLoadedFrom || 'not found'}`,
                `ORACLE_USE_THICK: ${status.oracleUseThickConfigured || 'auto'}`,
                `Configured ORACLE_CLIENT_LIB_DIR: ${status.configuredLibDir || 'not set'}`,
                `Resolved Oracle client folder: ${status.resolvedLibDir || 'not found'}`,
                `Bundled OCI detected: ${status.bundledOciDetected ? 'yes' : 'no'}`,
                `Bundled OCI path: ${status.bundledOciPath || 'n/a'}`
            ];

            detailsElement.textContent = lines.join('\n');
        } catch (error) {
            summaryElement.textContent = 'Unable to read Oracle runtime status.';
            detailsElement.textContent = error.message;
        }
    }

    displaySelectedFile() {
        const fileInfo = document.getElementById('selectedFile');
        const fileName = this.selectedFilePath.split('\\').pop() || this.selectedFilePath.split('/').pop();
        const metadata = this.selectedFileMetadata;
        const validationMarkup = metadata?.filenameValidationSkipped ? '' : metadata?.isValid
            ? `
            <small>Week: WK${String(metadata.weekNumber).padStart(2, '0')} | Year: ${metadata.year} | Month: ${String(metadata.month).padStart(2, '0')}</small><br>
            <small>Start date: ${metadata.startDateLabel}</small><br>
            <small>End date: ${metadata.endDateLabel}${metadata.spansNextMonth ? ' (next month)' : ''}</small>
        `
            : `
            <small class="file-validation-error">Filename validation failed: ${metadata?.error || 'Unknown filename format error.'}</small>
        `;
        
        fileInfo.innerHTML = `
            <strong>Selected file:</strong> ${fileName}<br>
            <small>Path: ${this.selectedFilePath}</small><br>
            ${validationMarkup}
        `;
        fileInfo.classList.add('show');
        
        this.updateConvertButtonState();
    }

    async selectXsdFile() {
        try {
            const result = await window.electronAPI.selectXsdFile();
            
            if (!result.canceled && result.filePaths.length > 0) {
                this.selectedXsdPath = result.filePaths[0];
                await this.loadXsdSchema();
                this.displaySelectedXsd();
            }
        } catch (error) {
            this.showError('Error selecting XSD file: ' + error.message);
        }
    }

    displaySelectedXsd() {
        const xsdInfo = document.getElementById('selectedXsd');
        const fileName = this.selectedXsdPath.split('\\').pop() || this.selectedXsdPath.split('/').pop();
        
        xsdInfo.innerHTML = `
            <strong>Selected XSD:</strong> ${fileName}<br>
            <small>Path: ${this.selectedXsdPath}</small>
        `;
        xsdInfo.classList.add('show');
    }

    async loadXsdSchema() {
        try {
            const xsdContent = await window.electronAPI.readFile(this.selectedXsdPath);
            const parser = new DOMParser();
            this.xsdSchema = parser.parseFromString(xsdContent, 'text/xml');
            
            if (this.xsdSchema.getElementsByTagName('parsererror').length > 0) {
                throw new Error('Invalid XSD file');
            }
            
            // Parse XSD schema for element definitions
            this.parseXsdSchema();
        } catch (error) {
            this.showError('Error loading XSD schema: ' + error.message);
            this.selectedXsdPath = null;
            this.xsdSchema = null;
        }
    }

    async selectMappingFile() {
        try {
            const result = await window.electronAPI.selectMappingFile();
            
            if (!result.canceled && result.filePaths.length > 0) {
                this.selectedMappingPath = result.filePaths[0];
                await this.loadMappingConfiguration();
                this.displaySelectedMapping();
            }
        } catch (error) {
            this.showError('Error selecting mapping file: ' + error.message);
        }
    }

    displaySelectedMapping() {
        const mappingInfo = document.getElementById('selectedMapping');
        const fileName = this.selectedMappingPath.split('\\').pop() || this.selectedMappingPath.split('/').pop();
        
        mappingInfo.innerHTML = `
            <strong>Selected Mapping:</strong> ${fileName}<br>
            <small>Path: ${this.selectedMappingPath}</small>
            <small>Rules loaded: ${this.mappingRules.size}</small>
        `;
        mappingInfo.classList.add('show');
    }

    async loadMappingConfiguration() {
        try {
            const mappingContent = await window.electronAPI.readFile(this.selectedMappingPath);
            this.parseMappingConfiguration(mappingContent);
        } catch (error) {
            this.showError('Error loading mapping configuration: ' + error.message);
            this.selectedMappingPath = null;
            this.mappingRules.clear();
            this.fieldMappings.clear();
            this.pathMappings.clear();
        }
    }

    parseMappingConfiguration(csvContent) {
        this.mappingRules.clear();
        this.fieldMappings.clear();
        this.pathMappings.clear();

        const lines = csvContent.split('\n');
        const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));
        
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line === '') continue;
            
            const values = this.parseCSVLine(line);
            if (values.length < headers.length) continue;
            
            const rule = {};
            headers.forEach((header, index) => {
                rule[header] = values[index] ? values[index].replace(/"/g, '') : '';
            });
            
            // Create mapping rule based on mapping_type
            const mappingType = rule.mapping_type || 'path_exact';
            const sourcePath = rule.source_path || '';
            const sourceAttribute = rule.source_attribute || '';
            const targetField = rule.target_field || '';
            
            const mappingKey = `${mappingType}:${sourcePath}:${sourceAttribute}`;
            this.mappingRules.set(mappingKey, rule);
            
            // Create path-based mappings for hierarchical lookup
            if (sourcePath) {
                // Support both dot notation and slash notation
                const normalizedPath = sourcePath.replace(/\./g, '/');
                this.pathMappings.set(normalizedPath, rule);
                
                // Also store simple path patterns
                const pathParts = normalizedPath.split('/');
                const simplePattern = pathParts[pathParts.length - 1]; // Last element
                if (simplePattern && sourceAttribute) {
                    const simpleKey = `${simplePattern}.${sourceAttribute}`;
                    this.pathMappings.set(simpleKey, rule);
                }
            }
        }
    }

    parseCSVLine(line) {
        const values = [];
        let current = '';
        let inQuotes = false;
        
        for (let i = 0; i < line.length; i++) {
            const char = line[i];
            if (char === '"') {
                inQuotes = !inQuotes;
            } else if (char === ',' && !inQuotes) {
                values.push(current);
                current = '';
            } else {
                current += char;
            }
        }
        values.push(current);
        return values;
    }

    // Apply hierarchical mapping to element data
    applyHierarchicalMapping(elementPath, elementName, attributeName, originalValue) {
        // Try exact path match first
        const exactKey = `path_exact:${elementPath}:${attributeName}`;
        if (this.mappingRules.has(exactKey)) {
            return this.applyMappingRule(this.mappingRules.get(exactKey), originalValue);
        }
        
        // Try wildcard path patterns
        for (const [ruleKey, rule] of this.mappingRules) {
            if (rule.mapping_type === 'path_wildcard') {
                const pattern = rule.source_path.replace(/\*/g, '.*');
                const regex = new RegExp(pattern);
                if (regex.test(elementPath) && rule.source_attribute === attributeName) {
                    return this.applyMappingRule(rule, originalValue);
                }
            }
        }
        
        // Try simple element.attribute mapping
        const simpleKey = `${elementName}.${attributeName}`;
        if (this.pathMappings.has(simpleKey)) {
            return this.applyMappingRule(this.pathMappings.get(simpleKey), originalValue);
        }
        
        // Try dot notation path (convert to slash)
        const dotPath = elementPath.replace(/\//g, '.');
        const dotKey = `path_exact:${dotPath}:${attributeName}`;
        if (this.mappingRules.has(dotKey)) {
            return this.applyMappingRule(this.mappingRules.get(dotKey), originalValue);
        }
        
        // Return original if no mapping found
        return { field: attributeName, value: originalValue };
    }

    applyMappingRule(rule, originalValue) {
        let mappedValue = originalValue;
        let mappedField = rule.target_field || rule.source_attribute;
        
        // Apply value mapping if specified
        if (rule.source_value && rule.target_value) {
            if (rule.source_value === '*' || rule.source_value === originalValue) {
                mappedValue = rule.target_value;
            }
        }
        
        // Apply formatting if specified
        if (rule.target_value && rule.target_value.startsWith('format_')) {
            mappedValue = this.applyFormatter(rule.target_value, originalValue);
        }
        
        return { field: mappedField, value: mappedValue };
    }

    applyFormatter(formatter, value) {
        switch (formatter) {
            case 'format_date':
                try {
                    const date = new Date(value);
                    return date.toLocaleDateString('en-US', { 
                        year: 'numeric', month: 'long', day: 'numeric' 
                    });
                } catch {
                    return value;
                }
            case 'format_time':
                try {
                    const time = new Date(`1970-01-01T${value}`);
                    return time.toLocaleTimeString('en-US', { 
                        hour12: false, hour: '2-digit', minute: '2-digit' 
                    });
                } catch {
                    return value;
                }
            case 'format_uppercase':
                return value ? value.toString().toUpperCase() : value;
            case 'format_lowercase':
                return value ? value.toString().toLowerCase() : value;
            default:
                return value;
        }
    }

    parseXsdSchema() {
        this.schemaDefinitions = new Map();
        this.elementMappings = new Map(); // Maps element names to their schema definitions
        
        if (!this.xsdSchema) return;
        
        // Parse complex types with enhanced timetable-specific handling
        const complexTypes = this.xsdSchema.querySelectorAll('xs\\:complexType, complexType');
        for (let complexType of complexTypes) {
            const typeName = complexType.getAttribute('name');
            if (typeName) {
                const definition = this.parseComplexType(complexType);
                this.schemaDefinitions.set(typeName, definition);
                
                // Create element mappings for timetable elements
                if (this.mainParentElements.includes(typeName.toLowerCase()) || 
                    this.mainParentElements.includes(this.toCamelCase(typeName))) {
                    this.elementMappings.set(typeName.toLowerCase(), definition);
                    this.elementMappings.set(this.toCamelCase(typeName), definition);
                }
            }
        }
        
        // Parse simple types
        const simpleTypes = this.xsdSchema.querySelectorAll('xs\\:simpleType, simpleType');
        for (let simpleType of simpleTypes) {
            const typeName = simpleType.getAttribute('name');
            if (typeName) {
                this.schemaDefinitions.set(typeName, this.parseSimpleType(simpleType));
            }
        }
        
        // Parse root elements and build element hierarchy
        const elements = this.xsdSchema.querySelectorAll('xs\\:element, element');
        for (let element of elements) {
            const elementName = element.getAttribute('name');
            const elementType = element.getAttribute('type');
            if (elementName) {
                const definition = this.parseElement(element);
                this.schemaDefinitions.set(elementName, definition);
                this.elementMappings.set(elementName, definition);
                
                // If this element has a type, link to that type's definition
                if (elementType && this.schemaDefinitions.has(elementType)) {
                    definition.typeDefinition = this.schemaDefinitions.get(elementType);
                }
            }
        }
        
        // Build enhanced mappings for timetable-specific elements
        this.buildTimetableElementMappings();
    }

    toCamelCase(str) {
        return str.charAt(0).toLowerCase() + str.slice(1);
    }

    buildTimetableElementMappings() {
        // Special handling for timetable root structure
        const timetableType = this.schemaDefinitions.get('Timetable');
        if (timetableType && timetableType.elements) {
            timetableType.elements.forEach((elementDef, elementName) => {
                this.elementMappings.set(elementName, elementDef);
                
                // Also map the type if it exists
                if (elementDef.type) {
                    const typeName = elementDef.type.replace('rail3:', '');
                    const typeDefinition = this.schemaDefinitions.get(typeName);
                    if (typeDefinition) {
                        this.elementMappings.set(elementName, typeDefinition);
                        elementDef.typeDefinition = typeDefinition;
                    }
                }
            });
        }
    }

    parseComplexType(complexType) {
        const definition = {
            type: 'complexType',
            elements: new Map(),
            attributes: new Map(),
            documentation: ''
        };
        
        // Parse documentation
        const documentation = complexType.querySelector('xs\\:documentation, documentation');
        if (documentation) {
            definition.documentation = documentation.textContent.trim();
        }
        
        // Parse child elements
        const sequence = complexType.querySelector('xs\\:sequence, sequence');
        if (sequence) {
            const elements = sequence.querySelectorAll('xs\\:element, element');
            for (let element of elements) {
                const name = element.getAttribute('name');
                const type = element.getAttribute('type');
                const minOccurs = element.getAttribute('minOccurs') || '1';
                const maxOccurs = element.getAttribute('maxOccurs') || '1';
                
                if (name) {
                    definition.elements.set(name, {
                        type: type,
                        minOccurs: minOccurs,
                        maxOccurs: maxOccurs,
                        documentation: this.getElementDocumentation(element)
                    });
                }
            }
        }
        
        // Parse attributes
        const attributes = complexType.querySelectorAll('xs\\:attribute, attribute');
        for (let attribute of attributes) {
            const name = attribute.getAttribute('name');
            const type = attribute.getAttribute('type');
            const use = attribute.getAttribute('use') || 'optional';
            
            if (name) {
                definition.attributes.set(name, {
                    type: type,
                    use: use,
                    documentation: this.getElementDocumentation(attribute)
                });
            }
        }
        
        return definition;
    }

    parseSimpleType(simpleType) {
        const definition = {
            type: 'simpleType',
            baseType: '',
            restrictions: [],
            documentation: ''
        };
        
        const documentation = simpleType.querySelector('xs\\:documentation, documentation');
        if (documentation) {
            definition.documentation = documentation.textContent.trim();
        }
        
        const restriction = simpleType.querySelector('xs\\:restriction, restriction');
        if (restriction) {
            definition.baseType = restriction.getAttribute('base') || '';
            
            // Parse enumeration values
            const enumerations = restriction.querySelectorAll('xs\\:enumeration, enumeration');
            for (let enumeration of enumerations) {
                definition.restrictions.push({
                    type: 'enumeration',
                    value: enumeration.getAttribute('value')
                });
            }
        }
        
        return definition;
    }

    parseElement(element) {
        return {
            type: 'element',
            dataType: element.getAttribute('type') || '',
            minOccurs: element.getAttribute('minOccurs') || '1',
            maxOccurs: element.getAttribute('maxOccurs') || '1',
            documentation: this.getElementDocumentation(element)
        };
    }

    getElementDocumentation(element) {
        const annotation = element.querySelector('xs\\:annotation, annotation');
        if (annotation) {
            const documentation = annotation.querySelector('xs\\:documentation, documentation');
            if (documentation) {
                return documentation.textContent.trim();
            }
        }
        return '';
    }

    updateConvertButtonState() {
        const disabled = !this.selectedFilePath || !this.selectedFileMetadata?.isValid;
        document.getElementById('createDatasetBtn').disabled = disabled;
        document.getElementById('createDatasetV203Btn').disabled = disabled;
    }

    async createDataset(dldVersion = '03.20') {
        if (!this.selectedFilePath) return;

        this.clearResultMessage();
        const startedAt = new Date();
        const startedAtText = startedAt.toLocaleString();
        const startTime = performance.now();
        const tripProgress = { processed: 0, total: 0 };

        try {
            this.updateProgress(0, `Reading RailML file... Started: ${startedAtText}`);

            const { size: sourceFileSize } = await window.electronAPI.getFileSize(this.selectedFilePath);
            if (sourceFileSize >= RailMLToDatasetConverter.LARGE_DLD_FILE_SIZE) {
                await this.createDldFromLargeFile(dldVersion, sourceFileSize, startedAtText, startTime, tripProgress);
                return;
            }
            
            // Read the XML file
            const filePath = this.selectedFilePath;
            const xmlChunks = [];
            const removeReadProgressListener = window.electronAPI.onReadFileProgress((progress) => {
                if (progress.filePath !== filePath) {
                    return;
                }

                const fraction = progress.totalBytes > 0 ? progress.bytesRead / progress.totalBytes : 1;
                const readPercent = Math.min(9, fraction * 9);
                const readMegabytes = (progress.bytesRead / (1024 * 1024)).toFixed(1);
                const totalMegabytes = (progress.totalBytes / (1024 * 1024)).toFixed(1);
                this.updateProgress(readPercent, `Reading RailML file... ${readMegabytes} of ${totalMegabytes} MB`);
            });
            const removeReadChunkListener = window.electronAPI.onReadFileChunk((message) => {
                if (message.filePath !== filePath) {
                    return;
                }

                try {
                    xmlChunks.push(message.chunk);
                } finally {
                    window.electronAPI.acknowledgeReadFileChunk(message.requestId, message.sequence);
                }
            });
            let xmlContent;
            try {
                await window.electronAPI.readFile(filePath);
                this.updateProgress(9, 'Preparing XML text for parsing...');
                xmlContent = xmlChunks.join('');
                xmlChunks.length = 0;
            } finally {
                removeReadProgressListener();
                removeReadChunkListener();
            }
            this.updateProgress(10, 'Parsing XML structure...');
            
            // Parse XML
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(xmlContent, 'text/xml');
            
            if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
                throw new Error('Invalid XML file');
            }

            let progressStep = this.xsdSchema ? 30 : 40;
            this.updateProgress(progressStep, 'Creating structured dataset from RailML...');
            
            // Get conversion options
            const includeAttributes = document.getElementById('includeAttributes').checked;
            const includeHierarchy = document.getElementById('includeHierarchy').checked;
            const includeTextContent = document.getElementById('includeTextContent').checked;
            const resolveCrossReferences = document.getElementById('resolveCrossReferences').checked;
            this.maxReferenceDepth = parseInt(document.getElementById('maxReferenceDepth').value) || 5;

            window.railMLConversionContext = {
                selectedFilePath: this.selectedFilePath,
                selectedFileMetadata: this.selectedFileMetadata,
                selectedTimetableType: this.selectedTimetableType,
                dldVersion,
                selectedTimetableDescription: getSelectedTimetableDescription(),
                tripProgress,
                progressStart: progressStep,
                progressEnd: 80,
                reportLogFile: (details) => this.showLogFileDetails(details),
                reportProgress: (percentage, message) => this.updateProgress(percentage, message)
            };
            
            // Create structured dataset
            this.xmlDataset = await this.createDatasetFromXML(
                xmlDoc, 
                includeAttributes, 
                includeHierarchy, 
                includeTextContent,
                resolveCrossReferences
            );
            
            this.updateProgress(80, 'Dataset created successfully!');
            
            // Show dataset information and export options
            this.showDatasetInfo();

            const completedAt = new Date();
            const completedAtText = completedAt.toLocaleString();
            const durationSeconds = ((performance.now() - startTime) / 1000).toFixed(2);
            const timingSummary = `Started: ${startedAtText}\nCompleted: ${completedAtText}\nTrips processed: ${tripProgress.processed} of ${tripProgress.total}\nTotal execution time: ${durationSeconds} seconds`;
            this.updateProgress(100, `Conversion complete | Trips processed: ${tripProgress.processed} of ${tripProgress.total} | Started: ${startedAtText} | Ended: ${completedAtText} | Total: ${durationSeconds}s`);
            this.showResult(timingSummary);
            
        } catch (error) {
            const completedAtText = new Date().toLocaleString();
            const durationSeconds = ((performance.now() - startTime) / 1000).toFixed(2);
            const timingSummary = `Started: ${startedAtText}\nEnded: ${completedAtText}\nTrips processed: ${tripProgress.processed} of ${tripProgress.total}\nTotal execution time: ${durationSeconds} seconds`;
            this.showError(`Conversion failed: ${error.message}\n${timingSummary}`);
            this.updateProgress(0, `Conversion failed | Trips processed: ${tripProgress.processed} of ${tripProgress.total} | Started: ${startedAtText} | Ended: ${completedAtText} | Total: ${durationSeconds}s`);
        }
    }

    async createDldFromLargeFile(dldVersion, fileSize, startedAtText, startTime, tripProgress) {
        this.idIndex.clear();
        const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const data = {};
        const filePath = this.selectedFilePath;
        const fileName = this.selectedFileMetadata?.fileName || filePath.split(/[\\\/]/).pop() || 'unknown';
        const removeBatchListener = window.electronAPI.onRailMLDldBatch((batch) => {
            if (batch.requestId !== requestId) {
                return;
            }

            try {
                for (const [key, records] of Object.entries(batch.records)) {
                    if (key === 'idLookup') {
                        for (const [id, resolvedId] of records) {
                            if (!this.idIndex.has(id)) {
                                this.idIndex.set(id, resolvedId);
                            }
                        }
                        continue;
                    }

                    if (!data[key]) {
                        data[key] = [];
                    }
                    for (const record of records) {
                        data[key].push(record);
                    }
                }
            } finally {
                window.electronAPI.acknowledgeRailMLDldBatch(requestId, batch.batchId);
            }
        });
        const removeProgressListener = window.electronAPI.onRailMLDldProgress((progress) => {
            if (progress.requestId !== requestId) {
                return;
            }

            const fraction = progress.totalBytes > 0 ? progress.bytesRead / progress.totalBytes : 1;
            const percent = 5 + fraction * 25;
            const readMegabytes = (progress.bytesRead / (1024 * 1024)).toFixed(1);
            const totalMegabytes = (progress.totalBytes / (1024 * 1024)).toFixed(1);
            this.updateProgress(percent, `Parsing RailML file for DLD data... ${readMegabytes} of ${totalMegabytes} MB`);
        });

        window.railMLConversionContext = {
            selectedFilePath: filePath,
            selectedFileMetadata: this.selectedFileMetadata,
            selectedTimetableType: this.selectedTimetableType,
            selectedTimetableDescription: null,
            dldVersion,
            tripProgress,
            progressStart: 30,
            progressEnd: 80,
            reportLogFile: (details) => this.showLogFileDetails(details),
            reportProgress: (percentage, message) => this.updateProgress(percentage, message)
        };

        let parseResult;
        try {
            parseResult = await window.electronAPI.parseRailMLDldFile(filePath, 0, requestId);
        } finally {
            removeBatchListener();
            removeProgressListener();
        }

        const selectedTimetableId = parseResult.selectedTimetable?.id || null;
        let timetableDescription = `Timetable ${parseResult.timetableCount > 0 ? 1 : 0}`;
        if (window.electronAPI.listTimetablesFromOracle) {
            try {
                const result = await window.electronAPI.listTimetablesFromOracle();
                if (result?.success && Array.isArray(result.timetables)) {
                    const matchingTimetables = result.timetables.filter((timetable) =>
                        this.matchesTimetableType(timetable, this.selectedTimetableType)
                    );
                    const match = selectedTimetableId
                        ? matchingTimetables.find((timetable) => String(timetable.id) === String(selectedTimetableId))
                        : matchingTimetables[0];
                    timetableDescription = match?.label || selectedTimetableId || timetableDescription;
                }
            } catch (error) {
                console.warn('Timetable description lookup skipped:', error.message);
            }
        }
        this.selectedTimetableId = selectedTimetableId;
        window.railMLConversionContext.selectedTimetableDescription = timetableDescription;

        window.railMLData = data;
        window.railMLDldIdIndex = this.idIndex;
        this.xmlDataset = {
            metadata: {
                documentName: fileName,
                sourceFile: fileName,
                totalElements: Object.values(parseResult.counts).reduce((total, count) => total + count, 0),
                dldOnly: true
            },
            data,
            worksheets: {}
        };

        this.updateProgress(30, `Collected DLD data from RailML Parsing | ${parseResult.counts.operationalTrain} trains | ${parseResult.counts.baseItinerary} base itineraries`);

        const originalLog = console.log;
        console.log = () => {};
        try {
            await processOperationalTrains();
        } finally {
            console.log = originalLog;
        }

        const completedAtText = new Date().toLocaleString();
        const durationSeconds = ((performance.now() - startTime) / 1000).toFixed(2);
        const timingSummary = `Started: ${startedAtText}\nCompleted: ${completedAtText}\nTrips processed: ${tripProgress.processed} of ${tripProgress.total}\nSource size: ${(fileSize / (1024 * 1024)).toFixed(1)} MB\nTotal execution time: ${durationSeconds} seconds`;
        this.updateProgress(100, `DLD generation complete | Trips processed: ${tripProgress.processed} of ${tripProgress.total} | Total: ${durationSeconds}s`);
        this.showResult(timingSummary);
    }

    async createDatasetFromXML(xmlDoc, includeAttributes, includeHierarchy, includeTextContent, resolveCrossReferences = false) {
        const rootElement = xmlDoc.documentElement;
        const dataset = {
            metadata: {
                createdAt: new Date().toISOString(),
                documentName: this.selectedFilePath ? this.selectedFilePath.split(/[\\\/]/).pop() : 'unknown',
                rootElement: rootElement ? rootElement.nodeName : 'unknown',
                sourceFile: this.selectedFilePath ? this.selectedFilePath.split(/[\\\/]/).pop() : 'unknown',
                schemaFile: this.selectedXsdPath ? this.selectedXsdPath.split(/[\\\/]/).pop() : null,
                totalElements: 0,
                options: {
                    includeAttributes,
                    includeHierarchy,
                    includeTextContent,
                    resolveCrossReferences,
                    maxReferenceDepth: this.maxReferenceDepth
                },
                crossReferenceStats: {
                    totalIds: 0,
                    totalReferences: 0,
                    resolvedReferences: 0,
                    unresolvedReferences: 0
                }
            },
            elements: new Map(),
            relationships: new Map(),
            worksheets: {},
            data: {} // Flattened data structure for easy access
        };

        // Convert to worksheet format for compatibility with existing export functions
        const worksheetData = this.xmlToExcelWorksheets(xmlDoc, includeAttributes, includeHierarchy, includeTextContent);
        dataset.worksheets = worksheetData;

        // Create structured element maps for advanced dataset functionality
        this.createElementMaps(xmlDoc, dataset);
        
        // Build cross-reference indexes and resolve if requested
        if (resolveCrossReferences) {
            this.buildCrossReferenceIndexes(xmlDoc, dataset);
            this.resolveCrossReferences(dataset);
            
            // Update metadata with cross-reference statistics
            dataset.metadata.crossReferenceStats.totalIds = this.idIndex.size;
            dataset.metadata.crossReferenceStats.totalReferences = this.referenceIndex.size;
            dataset.metadata.crossReferenceStats.resolvedReferences = this.resolvedReferences.size;
        }
        
        // Create flattened data structure for easy programmatic access
        await this.createFlattenedData(xmlDoc, dataset, includeAttributes, includeHierarchy, includeTextContent);

        return dataset;
    }

    createElementMaps(xmlDoc, dataset) {
        let elementCounter = 0;
        
        const traverse = (node, parentId = null) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
                const elementId = `elem_${elementCounter++}`;
                
                const elementData = {
                    id: elementId,
                    name: node.nodeName,
                    parentId: parentId,
                    attributes: {},
                    children: [],
                    path: this.getElementPath(node),
                    data: this.extractElementDataForDataset(node, null, elementId)
                };

                // Store attributes
                if (node.attributes) {
                    for (let i = 0; i < node.attributes.length; i++) {
                        const attr = node.attributes[i];
                        elementData.attributes[attr.name] = attr.value;
                    }
                }

                dataset.elements.set(elementId, elementData);
                
                // Add to parent's children
                if (parentId && dataset.elements.has(parentId)) {
                    dataset.elements.get(parentId).children.push(elementId);
                }

                // Store relationship
                if (parentId) {
                    if (!dataset.relationships.has(parentId)) {
                        dataset.relationships.set(parentId, []);
                    }
                    dataset.relationships.get(parentId).push(elementId);
                }

                // Process children
                for (let child of node.children) {
                    traverse(child, elementId);
                }
            }
        };

        traverse(xmlDoc.documentElement);
        dataset.metadata.totalElements = elementCounter;
        
        // Create element type counts for summary
        dataset.elementTypeCounts = new Map();
        for (const [id, element] of dataset.elements) {
            const type = element.name;
            dataset.elementTypeCounts.set(type, (dataset.elementTypeCounts.get(type) || 0) + 1);
        }
    }

    async createFlattenedData(xmlDoc, dataset, includeAttributes, includeHierarchy, includeTextContent) {
        const flattenedData = {};
        
        const processElementsIntoGroupedArrays = (parentElement, parentName) => {
            const elementGroups = {};
            
            Array.from(parentElement.children).forEach((child, globalIndex) => {
                if (child.nodeType === Node.ELEMENT_NODE) {
                    const elementType = child.nodeName;
                    
                    // Initialize array for this element type if not exists
                    if (!elementGroups[elementType]) {
                        elementGroups[elementType] = [];
                    }
                    
                    const elementData = {
                        elementType: elementType,
                        globalIndex: globalIndex,
                        typeIndex: elementGroups[elementType].length
                    };
                    
                    // Add all attributes with hierarchical mapping applied
                    if (includeAttributes && child.attributes) {
                        const elementPath = this.getElementPath(child);
                        for (let i = 0; i < child.attributes.length; i++) {
                            const attr = child.attributes[i];
                            
                            // Apply hierarchical mapping if mapping rules are loaded
                            if (this.mappingRules.size > 0) {
                                const mappingResult = this.applyHierarchicalMapping(
                                    elementPath, 
                                    child.nodeName, 
                                    attr.name, 
                                    attr.value
                                );
                                elementData[mappingResult.field] = mappingResult.value;
                            } else {
                                // Default behavior - use original attribute name and value
                                elementData[attr.name] = attr.value;
                            }
                        }
                    }
                    
                    // Add text content if requested
                    if (includeTextContent) {
                        const textContent = Array.from(child.childNodes)
                            .filter(node => node.nodeType === Node.TEXT_NODE)
                            .map(node => node.textContent.trim())
                            .filter(text => text.length > 0)
                            .join(' ');
                        
                        if (textContent) {
                            elementData.textContent = textContent;
                        }
                    }
                    
                    // Add hierarchy information if requested
                    if (includeHierarchy) {
                        elementData._parent = parentElement.nodeName;
                        elementData._path = this.getElementPath(child);
                    }
                    
                    // Process nested child elements recursively
                    const nestedGroups = this.processNestedElements(child, includeAttributes, includeHierarchy, includeTextContent);
                    Object.keys(nestedGroups).forEach(nestedType => {
                        elementData[nestedType] = nestedGroups[nestedType];
                    });
                    
                    // Add this element to its type group
                    elementGroups[elementType].push(elementData);
                }
            });
            
            return elementGroups;
        };
        
        // Process the root element to find timetable sections
        const rootElement = xmlDoc.documentElement;
        if (rootElement) {
            // Look for selected timetable element
            const timetableElements = Array.from(rootElement.querySelectorAll('timetable'));
            let timetableElement = null;

            if (timetableElements.length > 0) {
                if (this.selectedTimetableId) {
                    timetableElement = timetableElements.find((node) => node.getAttribute('id') === this.selectedTimetableId) || null;
                }

                if (!timetableElement) {
                    timetableElement = timetableElements[this.selectedTimetableIndex] || timetableElements[0];
                }
            }

            if (timetableElement) {
                // Process each main parent element
                this.mainParentElements.forEach(parentName => {
                    const parentElement = timetableElement.querySelector(parentName);
                    if (parentElement) {
                        const groupedElements = processElementsIntoGroupedArrays(parentElement, parentName);
                        // Merge grouped elements into flattenedData
                        Object.keys(groupedElements).forEach(elementType => {
                            flattenedData[elementType] = groupedElements[elementType];
                        });
                    }
                });
                
                // Also process any other direct children of timetable
                Array.from(timetableElement.children).forEach(child => {
                    const childName = child.nodeName;
                    if (!this.mainParentElements.includes(childName) && child.children.length > 0) {
                        const groupedElements = processElementsIntoGroupedArrays(child, childName);
                        Object.keys(groupedElements).forEach(elementType => {
                            if (!flattenedData[elementType]) {
                                flattenedData[elementType] = [];
                            }
                            flattenedData[elementType] = flattenedData[elementType].concat(groupedElements[elementType]);
                        });
                    }
                });
            }
            
            // Process other major sections outside timetable
            Array.from(rootElement.children).forEach(child => {
                const childName = child.nodeName;
                if (childName !== 'timetable' && child.children.length > 0) {
                    const groupedElements = processElementsIntoGroupedArrays(child, childName);
                    Object.keys(groupedElements).forEach(elementType => {
                        if (!flattenedData[elementType]) {
                            flattenedData[elementType] = [];
                        }
                        flattenedData[elementType] = flattenedData[elementType].concat(groupedElements[elementType]);
                    });
                }
            });
        }
        
        dataset.data = flattenedData;
        
        // Store a reference for easy access and log examples
        window.railMLData = flattenedData;
        
        // Log access examples to console
        console.log('RailML Dataset created with grouped element arrays:');
        console.log('- Access via: window.railMLData', window.railMLData);
        console.log('- Available element types:', Object.keys(flattenedData));
        
        // Show examples of the new structure
        Object.keys(flattenedData).forEach(elementType => {
            if (flattenedData[elementType].length > 0) {
                const count = flattenedData[elementType].length;
                console.log(`- ${elementType}: ${count} elements`);
                const firstElement = flattenedData[elementType][0];
                console.log(`  Example: window.railMLData.${elementType}[0]:`, firstElement);
                if (firstElement.name) {
                    console.log(`  Access: window.railMLData.${elementType}[0].name = "${firstElement.name}"`);
                }
            }
        });
        
        // Complete downstream identifier generation before reporting conversion as finished.
        await processOperationalTrains();
    }
    
    processNestedElements(parentElement, includeAttributes, includeHierarchy, includeTextContent) {
        const nestedGroups = {};
        
        Array.from(parentElement.children).forEach(child => {
            if (child.nodeType === Node.ELEMENT_NODE) {
                const childType = child.nodeName;
                
                if (!nestedGroups[childType]) {
                    nestedGroups[childType] = [];
                }
                
                const childData = {
                    elementType: childType
                };
                
                // Add child attributes with hierarchical mapping applied
                if (includeAttributes && child.attributes) {
                    const elementPath = this.getElementPath(child);
                    for (let i = 0; i < child.attributes.length; i++) {
                        const attr = child.attributes[i];
                        
                        // Apply hierarchical mapping if mapping rules are loaded
                        if (this.mappingRules.size > 0) {
                            const mappingResult = this.applyHierarchicalMapping(
                                elementPath, 
                                child.nodeName, 
                                attr.name, 
                                attr.value
                            );
                            childData[mappingResult.field] = mappingResult.value;
                        } else {
                            // Default behavior - use original attribute name and value
                            childData[attr.name] = attr.value;
                        }
                    }
                }
                
                // Add child text content
                if (includeTextContent) {
                    const textContent = Array.from(child.childNodes)
                        .filter(node => node.nodeType === Node.TEXT_NODE)
                        .map(node => node.textContent.trim())
                        .filter(text => text.length > 0)
                        .join(' ');
                    
                    if (textContent) {
                        childData.textContent = textContent;
                    }
                }
                
                // Recursively process nested children
                const deeperNested = this.processNestedElements(child, includeAttributes, includeHierarchy, includeTextContent);
                Object.keys(deeperNested).forEach(deepType => {
                    childData[deepType] = deeperNested[deepType];
                });
                
                nestedGroups[childType].push(childData);
            }
        });
        
        return nestedGroups;
    }

    extractElementDataForDataset(node, parent, elementId) {
        return this.extractElementData(node, parent ? this.getSchemaInfoForElement(parent.nodeName) : null);
    }

    enableExportButtons() {
        document.getElementById('exportExcelBtn').disabled = false;
        document.getElementById('exportJsonBtn').disabled = false;
        document.getElementById('exportCsvBtn').disabled = false;
    }

    displayDatasetInfo() {
        const info = document.getElementById('datasetInfo');
        if (this.xmlDataset) {
            let crossRefInfo = '';
            if (this.xmlDataset.metadata.options.resolveCrossReferences && 
                this.xmlDataset.metadata.crossReferenceStats) {
                const stats = this.xmlDataset.metadata.crossReferenceStats;
                crossRefInfo = `
                <div class="cross-reference-stats">
                    <h4>Cross-Reference Analysis</h4>
                    <p><strong>Total IDs found:</strong> ${stats.totalIds}</p>
                    <p><strong>Reference paths:</strong> ${stats.totalReferences}</p>
                    <p><strong>Resolved references:</strong> ${stats.resolvedReferences}</p>
                    <p><strong>Max depth:</strong> ${this.xmlDataset.metadata.options.maxReferenceDepth} levels</p>
                </div>`;
            }
            
            info.innerHTML = `
                <h3>Dataset Information</h3>
                <p><strong>Source File:</strong> ${this.xmlDataset.metadata.sourceFile}</p>
                <p><strong>Schema File:</strong> ${this.xmlDataset.metadata.schemaFile || 'None'}</p>
                <p><strong>Total Elements:</strong> ${this.xmlDataset.metadata.totalElements}</p>
                <p><strong>Worksheets:</strong> ${Object.keys(this.xmlDataset.worksheets).length}</p>
                <p><strong>Created:</strong> ${new Date(this.xmlDataset.metadata.createdAt).toLocaleString()}</p>
                ${crossRefInfo}
                <div class="dataset-worksheets">
                    <strong>Available Worksheets:</strong>
                    <ul>
                        ${Object.keys(this.xmlDataset.worksheets).map(name => 
                            `<li>${name} (${this.xmlDataset.worksheets[name].length} elements)</li>`
                        ).join('')}
                    </ul>
                </div>
            `;
            info.classList.add('show');
        }
    }

    async exportToExcel() {
        if (!this.xmlDataset) {
            this.showError('No dataset available. Please convert a RailML file first.');
            return;
        }

        try {
            this.updateProgress(0, 'Preparing Excel export...');
            
            const saveResult = await window.electronAPI.saveExcelFile();
            
            if (!saveResult.canceled && saveResult.filePath) {
                await window.electronAPI.writeExcelFile(saveResult.filePath, this.xmlDataset.worksheets);
                this.updateProgress(100, 'Excel export completed!');
                
                const xsdInfo = this.xsdSchema ? ' (with XSD schema enhancement)' : '';
                this.showResult(`Excel file saved to: ${saveResult.filePath}${xsdInfo}`);
            }
        } catch (error) {
            this.showError('Excel export failed: ' + error.message);
        }
    }

    async exportToJson() {
        if (!this.xmlDataset) {
            this.showError('No dataset available. Please convert a RailML file first.');
            return;
        }

        try {
            this.updateProgress(0, 'Preparing JSON export...');
            
            const saveResult = await window.electronAPI.saveJsonFile();
            
            if (!saveResult.canceled && saveResult.filePath) {
                // Convert Maps to Objects for JSON serialization
                const jsonData = {
                    ...this.xmlDataset,
                    elements: Object.fromEntries(this.xmlDataset.elements),
                    relationships: Object.fromEntries(this.xmlDataset.relationships),
                    // Include flattened data for easy access
                    flattenedData: this.xmlDataset.data
                };
                
                const jsonString = JSON.stringify(jsonData, null, 2);
                await window.electronAPI.writeFile(saveResult.filePath, jsonString);
                this.updateProgress(100, 'JSON export completed!');
                this.showResult(`JSON dataset saved to: ${saveResult.filePath}\n\nAccess flattened data: jsonData.flattenedData.operationalPoints.operationalPoint[0].name`);
            }
        } catch (error) {
            this.showError('JSON export failed: ' + error.message);
        }
    }

    async exportToCsv() {
        if (!this.xmlDataset) {
            this.showError('No dataset available. Please convert a RailML file first.');
            return;
        }

        try {
            this.updateProgress(0, 'Preparing CSV export...');
            
            const saveResult = await window.electronAPI.saveCsvFile();
            
            if (!saveResult.canceled && saveResult.filePath) {
                // Convert all worksheets to CSV format with enhanced cross-reference data
                let csvContent = '';
                
                Object.keys(this.xmlDataset.worksheets).forEach(sheetName => {
                    const data = this.xmlDataset.worksheets[sheetName];
                    if (data.length > 0) {
                        csvContent += `\n=== ${sheetName} ===\n`;
                        
                        // Enhance data with resolved references
                        const enhancedData = this.enhanceDataWithResolvedReferences(data, sheetName);
                        
                        if (enhancedData.length > 0) {
                            // Headers
                            const headers = Object.keys(enhancedData[0]);
                            csvContent += headers.map(header => this.escapeCSVField(header)).join(',') + '\n';
                            
                            // Data rows
                            enhancedData.forEach(row => {
                                const csvRow = headers.map(header => {
                                    const value = row[header] || '';
                                    return this.escapeCSVField(value);
                                }).join(',');
                                csvContent += csvRow + '\n';
                            });
                        }
                        
                        csvContent += '\n';
                    }
                });
                
                await window.electronAPI.writeFile(saveResult.filePath, csvContent);
                this.updateProgress(100, 'CSV export completed!');
                this.showResult(`CSV file saved to: ${saveResult.filePath}`);
            }
        } catch (error) {
            this.showError('CSV export failed: ' + error.message);
        }
    }

    xmlToExcelWorksheets(xmlDoc, includeAttributes, includeHierarchy, includeTextContent) {
        const worksheetData = {};
        
        // Initialize worksheets for each main parent element
        this.mainParentElements.forEach(parentName => {
            worksheetData[parentName] = [];
        });
        
        // Add a general "Other Elements" sheet for elements not under main parents
        worksheetData['Other Elements'] = [];

        // Find and process each main parent element
        this.mainParentElements.forEach(parentElementName => {
            const parentElements = this.findElementsByName(xmlDoc, parentElementName);
            
            parentElements.forEach(parentElement => {
                const elements = [];
                const headers = new Set(['Element Name']);
                
                if (includeHierarchy) {
                    headers.add('Parent Element');
                    headers.add('Hierarchy Path');
                }
                
                if (includeTextContent) {
                    headers.add('Text Content');
                }

                // Recursively traverse elements under this parent
                const traverse = (node, parentName = '', hierarchyPath = '') => {
                    if (node.nodeType === Node.ELEMENT_NODE) {
                        const element = {
                            'Element Name': node.nodeName
                        };

                        if (includeHierarchy) {
                            element['Parent Element'] = parentName;
                            element['Hierarchy Path'] = hierarchyPath ? `${hierarchyPath}/${node.nodeName}` : node.nodeName;
                        }

                        // Enhanced data extraction for comprehensive RailML structure
                        const elementData = this.extractElementData(node, parentElement ? this.getSchemaInfoForElement(parentElement.nodeName) : null);
                        
                        // Add element ID and reference information
                        if (node.getAttribute) {
                            const elementId = node.getAttribute('id') || node.getAttribute('ref') || '';
                            if (elementId) {
                                headers.add('Element ID');
                                element['Element ID'] = elementId;
                            }
                            
                            // Capture all attributes as separate columns
                            if (node.attributes && node.attributes.length > 0) {
                                for (let i = 0; i < node.attributes.length; i++) {
                                    const attr = node.attributes[i];
                                    const attrName = `@${attr.name}`;
                                    headers.add(attrName);
                                    element[attrName] = attr.value;
                                }
                            }
                        }
                        
                        // Add xpath-like location for reference
                        const elementPath = this.getElementPath(node);
                        if (elementPath) {
                            headers.add('Element Path');
                            element['Element Path'] = elementPath;
                        }
                        
                        // Add schema information if available
                        if (elementData.schemaInfo && Object.keys(elementData.schemaInfo).length > 0) {
                            if (elementData.schemaInfo.documentation) {
                                headers.add('Schema Description');
                                element['Schema Description'] = elementData.schemaInfo.documentation;
                            }
                            
                            if (elementData.schemaInfo.type || elementData.schemaInfo.dataType) {
                                headers.add('Schema Type');
                                element['Schema Type'] = elementData.schemaInfo.type || elementData.schemaInfo.dataType;
                            }
                            
                            if (elementData.schemaInfo.parentType) {
                                headers.add('Parent Schema Type');
                                element['Parent Schema Type'] = elementData.schemaInfo.parentType;
                            }
                        }
                        
                        // Add element structure information
                        if (elementData.elementStructure && Object.keys(elementData.elementStructure).length > 0) {
                            const structureInfo = [];
                            Object.entries(elementData.elementStructure).forEach(([childName, structure]) => {
                                const info = [];
                                if (structure.type && structure.type !== 'unknown') info.push(`type:${structure.type}`);
                                if (structure.required) info.push('required');
                                if (structure.occurrences > 1) info.push(`occurs:${structure.occurrences}`);
                                if (structure.hasNestedElements) info.push(`nested:${structure.nestedCount}`);
                                
                                if (info.length > 0) {
                                    structureInfo.push(`${childName}[${info.join(',')}]`);
                                }
                            });
                            
                            if (structureInfo.length > 0) {
                                headers.add('Element Structure');
                                element['Element Structure'] = structureInfo.join('; ');
                            }
                        }
                        
                        // Add direct text content
                        if (elementData.directText) {
                            headers.add('Direct Text');
                            element['Direct Text'] = elementData.directText;
                        }
                        
                        // Add full text content (including nested elements)
                        if (elementData.fullText && elementData.fullText !== elementData.directText) {
                            headers.add('Full Text Content');
                            element['Full Text Content'] = elementData.fullText;
                        }
                        
                        // Add all child element values with enhanced processing
                        if (elementData.childValues && Object.keys(elementData.childValues).length > 0) {
                            Object.keys(elementData.childValues).forEach(childName => {
                                const columnName = `Child: ${childName}`;
                                headers.add(columnName);
                                element[columnName] = elementData.childValues[childName];
                            });
                        }
                        
                        // Add reference information for complex elements
                        if (elementData.references && Object.keys(elementData.references).length > 0) {
                            Object.keys(elementData.references).forEach(refType => {
                                const columnName = `Ref: ${refType}`;
                                headers.add(columnName);
                                element[columnName] = elementData.references[refType];
                            });
                        }

                        if (includeTextContent) {
                            // Legacy text content for backward compatibility
                            element['Text Content'] = elementData.directText || elementData.fullText || '';
                        }

                        elements.push(element);

                        // Recursively process child elements
                        for (let child of node.children) {
                            traverse(child, node.nodeName, element['Hierarchy Path'] || node.nodeName);
                        }
                    }
                };

                // Start traversal from this parent element
                traverse(parentElement);
                
                // Add elements to the appropriate worksheet
                if (elements.length > 0) {
                    worksheetData[parentElementName].push(...elements);
                }
            });
        });

        // Process remaining elements that don't belong to main parents
        const otherElements = this.getOtherElements(xmlDoc, includeAttributes, includeHierarchy, includeTextContent);
        if (otherElements.length > 0) {
            worksheetData['Other Elements'] = otherElements;
        }

        // Remove empty worksheets
        Object.keys(worksheetData).forEach(sheetName => {
            if (worksheetData[sheetName].length === 0) {
                delete worksheetData[sheetName];
            }
        });

        return worksheetData;
    }

    findElementsByName(xmlDoc, elementName) {
        // Try both case-sensitive and case-insensitive searches
        const elements = [];
        
        // Direct search by tag name
        const directElements = xmlDoc.getElementsByTagName(elementName);
        for (let element of directElements) {
            elements.push(element);
        }
        
        // If no direct match, try case-insensitive search
        if (elements.length === 0) {
            const allElements = xmlDoc.getElementsByTagName('*');
            for (let element of allElements) {
                if (element.nodeName.toLowerCase() === elementName.toLowerCase()) {
                    elements.push(element);
                }
            }
        }
        
        return elements;
    }

    getOtherElements(xmlDoc, includeAttributes, includeHierarchy, includeTextContent) {
        const elements = [];
        const headers = new Set(['Element Name']);
        const processedElements = new Set();
        
        if (includeHierarchy) {
            headers.add('Parent Element');
            headers.add('Hierarchy Path');
        }
        
        if (includeTextContent) {
            headers.add('Text Content');
        }

        // Mark all elements under main parents as processed
        this.mainParentElements.forEach(parentElementName => {
            const parentElements = this.findElementsByName(xmlDoc, parentElementName);
            parentElements.forEach(parentElement => {
                this.markElementsAsProcessed(parentElement, processedElements);
            });
        });

        // Traverse all elements and collect those not under main parents
        const traverse = (node, parentName = '', hierarchyPath = '') => {
            if (node.nodeType === Node.ELEMENT_NODE && !processedElements.has(node)) {
                const element = {
                    'Element Name': node.nodeName
                };

                if (includeHierarchy) {
                    element['Parent Element'] = parentName;
                    element['Hierarchy Path'] = hierarchyPath ? `${hierarchyPath}/${node.nodeName}` : node.nodeName;
                }

                // Enhanced comprehensive element data extraction for other elements
                const elementData = this.extractElementData(node, parentName ? this.getSchemaInfoForElement(parentName) : null);
                
                // Add element ID and reference information
                if (node.getAttribute) {
                    const elementId = node.getAttribute('id') || node.getAttribute('ref') || '';
                    if (elementId) {
                        headers.add('Element ID');
                        element['Element ID'] = elementId;
                    }
                    
                    // Capture all attributes as separate columns
                    if (node.attributes && node.attributes.length > 0) {
                        for (let i = 0; i < node.attributes.length; i++) {
                            const attr = node.attributes[i];
                            const attrName = `@${attr.name}`;
                            headers.add(attrName);
                            element[attrName] = attr.value;
                        }
                    }
                }
                
                // Add xpath-like location for reference
                const elementPath = this.getElementPath(node);
                if (elementPath) {
                    headers.add('Element Path');
                    element['Element Path'] = elementPath;
                }
                
                // Add schema information if available
                if (elementData.schemaInfo && Object.keys(elementData.schemaInfo).length > 0) {
                    if (elementData.schemaInfo.documentation) {
                        headers.add('Schema Description');
                        element['Schema Description'] = elementData.schemaInfo.documentation;
                    }
                    
                    if (elementData.schemaInfo.type || elementData.schemaInfo.dataType) {
                        headers.add('Schema Type');
                        element['Schema Type'] = elementData.schemaInfo.type || elementData.schemaInfo.dataType;
                    }
                    
                    if (elementData.schemaInfo.parentType) {
                        headers.add('Parent Schema Type');
                        element['Parent Schema Type'] = elementData.schemaInfo.parentType;
                    }
                }
                
                // Add element structure information
                if (elementData.elementStructure && Object.keys(elementData.elementStructure).length > 0) {
                    const structureInfo = [];
                    Object.entries(elementData.elementStructure).forEach(([childName, structure]) => {
                        const info = [];
                        if (structure.type && structure.type !== 'unknown') info.push(`type:${structure.type}`);
                        if (structure.required) info.push('required');
                        if (structure.occurrences > 1) info.push(`occurs:${structure.occurrences}`);
                        if (structure.hasNestedElements) info.push(`nested:${structure.nestedCount}`);
                        
                        if (info.length > 0) {
                            structureInfo.push(`${childName}[${info.join(',')}]`);
                        }
                    });
                    
                    if (structureInfo.length > 0) {
                        headers.add('Element Structure');
                        element['Element Structure'] = structureInfo.join('; ');
                    }
                }
                
                // Add direct text content
                if (elementData.directText) {
                    headers.add('Direct Text');
                    element['Direct Text'] = elementData.directText;
                }
                
                // Add full text content (including nested elements)
                if (elementData.fullText && elementData.fullText !== elementData.directText) {
                    headers.add('Full Text Content');
                    element['Full Text Content'] = elementData.fullText;
                }
                
                // Add child element values as separate columns
                if (elementData.childValues && Object.keys(elementData.childValues).length > 0) {
                    Object.keys(elementData.childValues).forEach(childName => {
                        const columnName = `Child: ${childName}`;
                        headers.add(columnName);
                        element[columnName] = elementData.childValues[childName];
                    });
                }
                
                // Add reference information for complex elements
                if (elementData.references && Object.keys(elementData.references).length > 0) {
                    Object.keys(elementData.references).forEach(refType => {
                        const columnName = `Ref: ${refType}`;
                        headers.add(columnName);
                        element[columnName] = elementData.references[refType];
                    });
                }

                if (includeTextContent) {
                    element['Text Content'] = elementData.directText || elementData.fullText || '';
                }

                elements.push(element);
            }

            // Process child elements
            for (let child of node.children) {
                if (!processedElements.has(child)) {
                    traverse(child, node.nodeName, 
                           (hierarchyPath ? `${hierarchyPath}/${node.nodeName}` : node.nodeName));
                }
            }
        };

        traverse(xmlDoc.documentElement);
        return elements;
    }

    extractElementData(node, parentSchemaInfo = null) {
        const data = {
            directText: '',
            fullText: '',
            childValues: {},
            schemaInfo: {},
            elementStructure: {},
            references: {}
        };
        
        // Get schema information if available
        if (this.xsdSchema && this.schemaDefinitions) {
            const schemaInfo = this.getSchemaInfoForElement(node.nodeName, parentSchemaInfo);
            if (schemaInfo) {
                data.schemaInfo = schemaInfo;
            }
        }
        
        // Get direct text content (only text nodes that are direct children)
        const directTextNodes = Array.from(node.childNodes)
            .filter(child => child.nodeType === Node.TEXT_NODE)
            .map(child => child.textContent.trim())
            .filter(text => text.length > 0);
        
        if (directTextNodes.length > 0) {
            data.directText = directTextNodes.join(' ');
        }
        
        // Get full text content including nested elements
        const fullTextContent = node.textContent?.trim();
        if (fullTextContent && fullTextContent.length > 0) {
            data.fullText = fullTextContent;
        }
        
        // Extract references from attributes
        if (node.attributes) {
            for (let i = 0; i < node.attributes.length; i++) {
                const attr = node.attributes[i];
                if (attr.name.toLowerCase().includes('ref') || 
                    attr.name.toLowerCase().includes('id') ||
                    attr.name === 'href' || attr.name === 'src') {
                    data.references[attr.name] = attr.value;
                }
            }
        }
        
        // Extract values from direct child elements with enhanced schema context
        const childElements = Array.from(node.children);
        const childValueMap = new Map();
        const childStructureMap = new Map();
        
        childElements.forEach(child => {
            const childName = child.nodeName;
            const childTextContent = child.textContent?.trim();
            let childValue = '';
            let schemaContext = '';
            let structureInfo = {};
            
            // Get schema information for child element
            let childSchemaInfo = null;
            if (data.schemaInfo && data.schemaInfo.elements && data.schemaInfo.elements.has(childName)) {
                childSchemaInfo = data.schemaInfo.elements.get(childName);
            } else if (data.schemaInfo && data.schemaInfo.typeDefinition && 
                      data.schemaInfo.typeDefinition.elements && 
                      data.schemaInfo.typeDefinition.elements.has(childName)) {
                childSchemaInfo = data.schemaInfo.typeDefinition.elements.get(childName);
            } else {
                // Try to get schema info directly
                childSchemaInfo = this.getSchemaInfoForElement(childName, data.schemaInfo);
            }
            
            if (childSchemaInfo) {
                if (childSchemaInfo.documentation) {
                    schemaContext = ` (${childSchemaInfo.documentation})`;
                }
                
                structureInfo = {
                    type: childSchemaInfo.type || childSchemaInfo.dataType || 'unknown',
                    minOccurs: childSchemaInfo.minOccurs || '1',
                    maxOccurs: childSchemaInfo.maxOccurs || '1',
                    documentation: childSchemaInfo.documentation || '',
                    required: (childSchemaInfo.minOccurs && childSchemaInfo.minOccurs !== '0')
                };
            }
            
            // Enhanced value extraction for operational points and complex structures
            const elementInfo = this.extractComplexElementInfo(child);
            if (elementInfo.hasComplexContent) {
                childValue = elementInfo.summary;
            } else if (childTextContent && childTextContent.length > 0) {
                childValue = childTextContent + schemaContext;
            }
            
            // Extract attributes of child elements with schema context
            if (child.attributes && child.attributes.length > 0) {
                const attrs = [];
                for (let i = 0; i < child.attributes.length; i++) {
                    const attr = child.attributes[i];
                    let attrValue = `${attr.name}="${attr.value}"`;
                    
                    // Add schema info for attributes if available
                    if (childSchemaInfo && childSchemaInfo.attributes && childSchemaInfo.attributes.has(attr.name)) {
                        const attrSchema = childSchemaInfo.attributes.get(attr.name);
                        if (attrSchema.documentation) {
                            attrValue += ` {${attrSchema.documentation}}`;
                        }
                    }
                    
                    attrs.push(attrValue);
                    
                    // Capture references separately
                    if (attr.name.toLowerCase().includes('ref') || attr.name.toLowerCase().includes('id')) {
                        data.references[`${childName}_${attr.name}`] = attr.value;
                    }
                }
                const attrString = attrs.join(', ');
                
                childValue = childValue 
                    ? `${childValue} [${attrString}]` 
                    : `[${attrString}]${schemaContext}`;
            } else if (schemaContext && !childValue) {
                childValue = `(empty)${schemaContext}`;
            }
            
            // Handle nested elements for complex structures like operationalPoints
            if (child.children && child.children.length > 0) {
                const nestedInfo = this.extractNestedElementInfo(child, childSchemaInfo);
                if (nestedInfo) {
                    childValue += ` {Nested: ${nestedInfo}}`;
                    structureInfo.hasNestedElements = true;
                    structureInfo.nestedCount = child.children.length;
                }
            }
            
            if (childValue) {
                if (childValueMap.has(childName)) {
                    // If multiple children with same name, create array or append
                    const existing = childValueMap.get(childName);
                    const existingStructure = childStructureMap.get(childName);
                    
                    if (Array.isArray(existing)) {
                        existing.push(childValue);
                        existingStructure.occurrences = (existingStructure.occurrences || 1) + 1;
                    } else {
                        childValueMap.set(childName, [existing, childValue]);
                        existingStructure.occurrences = 2;
                    }
                    childStructureMap.set(childName, existingStructure);
                } else {
                    childValueMap.set(childName, childValue);
                    childStructureMap.set(childName, structureInfo);
                }
            } else if (Object.keys(structureInfo).length > 0) {
                // Even if no value, store structure info
                childStructureMap.set(childName, structureInfo);
            }
        });
        
        // Convert Maps to regular objects
        childValueMap.forEach((value, key) => {
            data.childValues[key] = Array.isArray(value) ? value.join('; ') : value;
        });
        
        childStructureMap.forEach((structure, key) => {
            data.elementStructure[key] = structure;
        });
        
        return data;
    }

    extractComplexElementInfo(element) {
        const summary = [];
        let hasComplexContent = false;
        
        // Check if this is a complex operational element
        const complexPatterns = ['operational', 'equipment', 'track', 'connection', 'point'];
        const isComplex = complexPatterns.some(pattern => 
            element.nodeName.toLowerCase().includes(pattern)
        );
        
        if (isComplex && element.children && element.children.length > 0) {
            hasComplexContent = true;
            
            // Extract key information from complex elements
            Array.from(element.children).forEach(child => {
                const childName = child.nodeName;
                const childText = child.textContent?.trim();
                
                if (childText && childText.length > 0) {
                    summary.push(`${childName}=${childText}`);
                }
                
                // Also capture important attributes
                if (child.attributes && child.attributes.length > 0) {
                    const importantAttrs = [];
                    for (let attr of child.attributes) {
                        if (['id', 'ref', 'name', 'type', 'value'].includes(attr.name.toLowerCase())) {
                            importantAttrs.push(`${attr.name}="${attr.value}"`);
                        }
                    }
                    if (importantAttrs.length > 0) {
                        summary.push(`${childName}[${importantAttrs.join(',')}]`);
                    }
                }
            });
        }
        
        return {
            hasComplexContent,
            summary: summary.length > 0 ? summary.join('; ') : ''
        };
    }

    /**
     * Build indexes for cross-reference resolution
     */
    buildCrossReferenceIndexes(xmlDoc, dataset) {
        console.log('Building cross-reference indexes...');
        
        // Clear existing indexes
        this.idIndex.clear();
        this.referenceIndex.clear();
        this.resolvedReferences.clear();
        
        // Traverse all elements and build indexes
        const traverse = (node, path = '', elementData = null) => {
            if (node.nodeType === Node.ELEMENT_NODE) {
                const currentPath = path ? `${path}/${node.nodeName}` : node.nodeName;
                
                // Index IDs from attributes
                if (node.attributes) {
                    for (let attr of node.attributes) {
                        const attrName = attr.name.toLowerCase();
                        const attrValue = attr.value;
                        
                        // Index ID attributes
                        if (attrName === 'id' || attrName.endsWith('id')) {
                            if (!this.idIndex.has(attrValue)) {
                                this.idIndex.set(attrValue, []);
                            }
                            this.idIndex.get(attrValue).push({
                                node: node,
                                path: currentPath,
                                attributeName: attr.name,
                                element: elementData
                            });
                        }
                        
                        // Index reference attributes
                        if (attrName.includes('ref') || attrName === 'href') {
                            if (!this.referenceIndex.has(currentPath)) {
                                this.referenceIndex.set(currentPath, []);
                            }
                            this.referenceIndex.get(currentPath).push({
                                node: node,
                                attributeName: attr.name,
                                referencedId: attrValue,
                                element: elementData
                            });
                        }
                    }
                }
                
                // Recursively process children
                for (let child of node.children) {
                    traverse(child, currentPath, elementData);
                }
            }
        };
        
        traverse(xmlDoc.documentElement);
        
        console.log(`Built indexes: ${this.idIndex.size} IDs, ${this.referenceIndex.size} reference paths`);
    }

    /**
     * Resolve cross-references and enrich dataset with linked data
     */
    resolveCrossReferences(dataset) {
        console.log('Resolving cross-references...');
        let resolvedCount = 0;
        
        // Process each element in the dataset
        for (const [elementId, elementData] of dataset.elements) {
            if (elementData.data && elementData.data.references) {
                const resolvedRefs = {};
                
                // Resolve each reference in the element
                for (const [refAttr, refValue] of Object.entries(elementData.data.references)) {
                    const resolved = this.resolveReference(refValue, 0);
                    if (resolved && resolved.length > 0) {
                        resolvedRefs[refAttr] = resolved;
                        resolvedCount++;
                    }
                }
                
                // Add resolved references to element data
                if (Object.keys(resolvedRefs).length > 0) {
                    elementData.data.resolvedReferences = resolvedRefs;
                }
            }
        }
        
        console.log(`Resolved ${resolvedCount} cross-references`);
    }

    /**
     * Recursively resolve a reference by ID
     * @param {string} refId - The referenced ID to resolve
     * @param {number} depth - Current recursion depth
     * @returns {Array} Array of resolved reference data
     */
    resolveReference(refId, depth = 0) {
        // Prevent infinite recursion
        if (depth >= this.maxReferenceDepth) {
            console.warn(`Maximum reference depth (${this.maxReferenceDepth}) reached for ID: ${refId}`);
            return null;
        }
        
        // Check cache first
        const cacheKey = `${refId}_${depth}`;
        if (this.resolvedReferences.has(cacheKey)) {
            return this.resolvedReferences.get(cacheKey);
        }
        
        // Find elements with this ID
        const referencedElements = this.idIndex.get(refId);
        if (!referencedElements || referencedElements.length === 0) {
            return null;
        }
        
        const resolvedData = referencedElements.map(refElement => {
            const data = {
                id: refId,
                path: refElement.path,
                nodeName: refElement.node.nodeName,
                attributes: {},
                textContent: refElement.node.textContent?.trim() || '',
                nestedReferences: {}
            };
            
            // Extract all attributes from the referenced element
            if (refElement.node.attributes) {
                for (let attr of refElement.node.attributes) {
                    data.attributes[attr.name] = attr.value;
                }
            }
            
            // Extract child element data
            data.children = this.extractChildElementData(refElement.node);
            
            // Recursively resolve nested references if depth allows
            if (depth < this.maxReferenceDepth - 1) {
                for (let attr of refElement.node.attributes || []) {
                    const attrName = attr.name.toLowerCase();
                    if (attrName.includes('ref') && attr.value !== refId) {
                        const nestedResolved = this.resolveReference(attr.value, depth + 1);
                        if (nestedResolved) {
                            data.nestedReferences[attr.name] = nestedResolved;
                        }
                    }
                }
            }
            
            return data;
        });
        
        // Cache the result
        this.resolvedReferences.set(cacheKey, resolvedData);
        
        return resolvedData;
    }

    /**
     * Extract data from child elements for cross-reference resolution
     */
    extractChildElementData(parentNode) {
        const childData = {};
        
        if (parentNode.children) {
            for (let child of parentNode.children) {
                const childName = child.nodeName;
                const childInfo = {
                    textContent: child.textContent?.trim() || '',
                    attributes: {}
                };
                
                // Extract child attributes
                if (child.attributes) {
                    for (let attr of child.attributes) {
                        childInfo.attributes[attr.name] = attr.value;
                    }
                }
                
                // Handle multiple children with same name
                if (childData[childName]) {
                    if (!Array.isArray(childData[childName])) {
                        childData[childName] = [childData[childName]];
                    }
                    childData[childName].push(childInfo);
                } else {
                    childData[childName] = childInfo;
                }
            }
        }
        
        return childData;
    }

    /**
     * Get enriched element data including resolved references
     */
    getEnrichedElementData(elementId) {
        const element = this.xmlDataset?.elements?.get(elementId);
        if (!element) return null;
        
        const enrichedData = { ...element };
        
        // Add resolved reference summaries
        if (element.data?.resolvedReferences) {
            enrichedData.referenceSummary = this.createReferenceSummary(element.data.resolvedReferences);
        }
        
        return enrichedData;
    }

    /**
     * Create a human-readable summary of resolved references
     */
    createReferenceSummary(resolvedReferences) {
        const summary = {};
        
        for (const [refAttr, refData] of Object.entries(resolvedReferences)) {
            if (Array.isArray(refData)) {
                summary[refAttr] = refData.map(ref => {
                    let desc = `${ref.nodeName} (${ref.path})`;
                    
                    // Add key attributes to summary
                    const keyAttrs = ['name', 'type', 'trainNumber', 'id'];
                    const attrs = [];
                    for (const key of keyAttrs) {
                        if (ref.attributes[key]) {
                            attrs.push(`${key}=${ref.attributes[key]}`);
                        }
                    }
                    
                    if (attrs.length > 0) {
                        desc += ` [${attrs.join(', ')}]`;
                    }
                    
                    if (ref.textContent) {
                        desc += ` = "${ref.textContent.substring(0, 50)}"${ref.textContent.length > 50 ? '...' : ''}`;
                    }
                    
                    // Add nested reference info
                    if (Object.keys(ref.nestedReferences).length > 0) {
                        const nestedCount = Object.keys(ref.nestedReferences).length;
                        desc += ` → ${nestedCount} nested ref${nestedCount > 1 ? 's' : ''}`;
                    }
                    
                    return desc;
                });
            }
        }
        
        return summary;
    }

    /**
     * Enhance CSV data with resolved cross-reference information
     * @param {Array} data - Original worksheet data
     * @param {string} sheetName - Name of the worksheet
     * @returns {Array} Enhanced data with resolved references
     */
    enhanceDataWithResolvedReferences(data, sheetName) {
        if (!this.xmlDataset?.metadata?.options?.resolveCrossReferences || !data || data.length === 0) {
            return data;
        }
        
        // Create a copy of the original data
        const enhancedData = data.map(row => ({ ...row }));
        
        // Try to match rows with elements that have resolved references
        enhancedData.forEach((row, index) => {
            // Look for matching elements based on path or other identifying information
            const matchingElements = this.findMatchingElementsForRow(row, sheetName);
            
            matchingElements.forEach(element => {
                if (element.data?.resolvedReferences) {
                    // Add resolved reference columns
                    for (const [refAttr, resolvedRefs] of Object.entries(element.data.resolvedReferences)) {
                        const columnName = `Resolved_${refAttr.replace('_', ' ')}`;
                        
                        if (Array.isArray(resolvedRefs) && resolvedRefs.length > 0) {
                            // Create a summary of resolved references
                            const refSummary = resolvedRefs.map(ref => {
                                let summary = `${ref.nodeName}[${ref.id}]`;
                                
                                // Add key attributes
                                const keyAttrs = ['name', 'trainNumber', 'type'];
                                const attrs = [];
                                for (const attr of keyAttrs) {
                                    if (ref.attributes[attr]) {
                                        attrs.push(`${attr}=${ref.attributes[attr]}`);
                                    }
                                }
                                
                                if (attrs.length > 0) {
                                    summary += `(${attrs.join(', ')})`;
                                }
                                
                                // Add nested reference count if applicable
                                if (ref.nestedReferences && Object.keys(ref.nestedReferences).length > 0) {
                                    summary += ` → +${Object.keys(ref.nestedReferences).length}nested`;
                                }
                                
                                return summary;
                            }).join('; ');
                            
                            row[columnName] = refSummary;
                        }
                    }
                    
                    // Add summary columns for reference statistics
                    const refCount = Object.keys(element.data.resolvedReferences).length;
                    if (refCount > 0) {
                        row['Reference_Count'] = refCount;
                        
                        const totalResolved = Object.values(element.data.resolvedReferences)
                            .reduce((total, refs) => total + (Array.isArray(refs) ? refs.length : 0), 0);
                        row['Total_Resolved_Links'] = totalResolved;
                    }
                }
            });
        });
        
        return enhancedData;
    }
    
    /**
     * Find elements that match a CSV row based on available identifying information
     */
    findMatchingElementsForRow(row, sheetName) {
        const matchingElements = [];
        
        if (!this.xmlDataset?.elements) {
            return matchingElements;
        }
        
        // Try to match based on various criteria
        for (const [elementId, element] of this.xmlDataset.elements) {
            let isMatch = false;
            
            // Match based on element name and parent context
            if (element.name && row['Element Name'] === element.name) {
                isMatch = true;
            }
            
            // Match based on path if available
            if (row['Element Path'] && element.path && row['Element Path'].includes(element.path)) {
                isMatch = true;
            }
            
            // Match based on ID attributes
            if (element.attributes) {
                for (const [attrName, attrValue] of Object.entries(element.attributes)) {
                    if (row[attrName] === attrValue || row[`${element.name}_${attrName}`] === attrValue) {
                        isMatch = true;
                        break;
                    }
                }
            }
            
            // Match based on sheet name and element hierarchy
            if (sheetName && element.path && element.path.toLowerCase().includes(sheetName.toLowerCase())) {
                isMatch = true;
            }
            
            if (isMatch) {
                matchingElements.push(element);
            }
        }
        
        return matchingElements;
    }

    getElementPath(node) {
        const path = [];
        let current = node;
        
        while (current && current.nodeType === Node.ELEMENT_NODE) {
            let nodeName = current.nodeName;
            
            // Add index if there are siblings with same name
            if (current.parentNode) {
                const siblings = Array.from(current.parentNode.children)
                    .filter(child => child.nodeName === nodeName);
                if (siblings.length > 1) {
                    const index = siblings.indexOf(current) + 1;
                    nodeName += `[${index}]`;
                }
            }
            
            // Add ID or other identifying attribute if available
            const id = current.getAttribute('id') || current.getAttribute('ref');
            if (id) {
                nodeName += `{${id}}`;
            }
            
            path.unshift(nodeName);
            current = current.parentNode;
            
            // Stop at railML root or after reasonable depth
            if (path.length > 10 || (current && current.nodeName === 'railML')) {
                if (current && current.nodeName === 'railML') {
                    path.unshift('railML');
                }
                break;
            }
        }
        
        return path.join('/');
    }

    extractNestedElementInfo(element, schemaInfo) {
        const nestedElements = Array.from(element.children);
        if (nestedElements.length === 0) return null;
        
        const nestedSummary = [];
        nestedElements.forEach(nested => {
            const nestedName = nested.nodeName;
            const nestedText = nested.textContent?.trim();
            
            if (nestedText && nestedText.length > 0) {
                nestedSummary.push(`${nestedName}="${nestedText}"`);
            } else if (nested.attributes && nested.attributes.length > 0) {
                const attrs = Array.from(nested.attributes)
                    .map(attr => `${attr.name}="${attr.value}"`)
                    .join(',');
                nestedSummary.push(`${nestedName}[${attrs}]`);
            } else {
                nestedSummary.push(nestedName);
            }
        });
        
        return nestedSummary.join(', ');
    }

    getSchemaInfoForElement(elementName, parentContext = null) {
        if (!this.schemaDefinitions && !this.elementMappings) return null;
        
        // First check element mappings
        if (this.elementMappings && this.elementMappings.has(elementName)) {
            const mapping = this.elementMappings.get(elementName);
            return this.enhanceSchemaInfo(mapping, elementName);
        }
        
        // Check direct element definition
        if (this.schemaDefinitions.has(elementName)) {
            const definition = this.schemaDefinitions.get(elementName);
            return this.enhanceSchemaInfo(definition, elementName);
        }
        
        // Check if element appears in complex types
        for (let [typeName, definition] of this.schemaDefinitions) {
            if (definition.type === 'complexType' && definition.elements && definition.elements.has(elementName)) {
                const elementDef = definition.elements.get(elementName);
                return this.enhanceSchemaInfo(elementDef, elementName, typeName);
            }
        }
        
        // Try case-insensitive search
        for (let [typeName, definition] of this.schemaDefinitions) {
            if (definition.type === 'complexType' && definition.elements) {
                for (let [elemName, elemDef] of definition.elements) {
                    if (elemName.toLowerCase() === elementName.toLowerCase()) {
                        return this.enhanceSchemaInfo(elemDef, elementName, typeName);
                    }
                }
            }
        }
        
        return null;
    }

    enhanceSchemaInfo(definition, elementName, parentType = null) {
        const enhanced = {
            ...definition,
            elementName: elementName,
            parentType: parentType
        };
        
        // If there's a type reference, resolve it
        if (definition.type && definition.type.startsWith('rail3:')) {
            const typeName = definition.type.replace('rail3:', '');
            if (this.schemaDefinitions.has(typeName)) {
                const typeDefinition = this.schemaDefinitions.get(typeName);
                enhanced.typeDefinition = typeDefinition;
                
                // Merge type definition information
                if (typeDefinition.elements) {
                    enhanced.elements = new Map([...(enhanced.elements || new Map()), ...typeDefinition.elements]);
                }
                if (typeDefinition.attributes) {
                    enhanced.attributes = new Map([...(enhanced.attributes || new Map()), ...typeDefinition.attributes]);
                }
                if (typeDefinition.documentation && !enhanced.documentation) {
                    enhanced.documentation = typeDefinition.documentation;
                }
            }
        }
        
        return enhanced;
    }

    markElementsAsProcessed(element, processedSet) {
        processedSet.add(element);
        for (let child of element.children) {
            this.markElementsAsProcessed(child, processedSet);
        }
    }

    updateProgress(percentage, message) {
        document.getElementById('progressFill').style.width = percentage + '%';
        document.getElementById('statusMessage').textContent = message;
    }

    showResult(message) {
        const resultInfo = document.getElementById('resultInfo');
        resultInfo.textContent = message;
        resultInfo.classList.remove('error');
        resultInfo.classList.add('show');
    }

    showError(message) {
        const resultInfo = document.getElementById('resultInfo');
        resultInfo.textContent = message;
        resultInfo.classList.add('error');
        resultInfo.classList.add('show');
        console.error(message);
    }

    showLogFileDetails({ label, filePath, summary, error }) {
        const logFilesInfo = document.getElementById('logFilesInfo');
        const logFilesList = document.getElementById('logFilesList');
        const entry = document.createElement('div');
        entry.className = 'log-file-entry';
        const heading = document.createElement('strong');
        heading.textContent = label;
        entry.appendChild(heading);
        const status = document.createElement('p');
        status.textContent = error ? `Write failed: ${error}` : `Saved | ${summary}`;
        if (error) {
            status.className = 'log-file-error';
        }
        entry.appendChild(status);
        if (filePath) {
            const path = document.createElement('p');
            path.className = 'log-file-path';
            path.textContent = filePath;
            entry.appendChild(path);
        }
        logFilesList.appendChild(entry);
        logFilesInfo.hidden = false;
    }

    clearResultMessage() {
        document.getElementById('logFilesList').replaceChildren();
        document.getElementById('logFilesInfo').hidden = true;
        const resultInfo = document.getElementById('resultInfo');
        if (!resultInfo) {
            return;
        }

        resultInfo.textContent = '';
        resultInfo.classList.remove('error');
        resultInfo.classList.remove('show');
    }
    
    showDatasetInfo() {
        if (!this.xmlDataset) return;
        
        const datasetInfoDiv = document.getElementById('datasetInfo');
        const datasetSummaryDiv = document.getElementById('datasetSummary');
        
        // Create summary text
        const summary = [
            `Document: ${this.xmlDataset.metadata.documentName}`,
            `Root Element: ${this.xmlDataset.metadata.rootElement}`,
            `Created: ${new Date(this.xmlDataset.metadata.createdAt).toLocaleString()}`,
            `Total Elements: ${this.xmlDataset.metadata.totalElements}`,
            `Element Types: ${this.xmlDataset.elementTypeCounts ? this.xmlDataset.elementTypeCounts.size : 0}`,
            `Relationships: ${this.xmlDataset.relationships.size}`,
            `Worksheets: ${Object.keys(this.xmlDataset.worksheets).length}`,
            '',
            'Element Breakdown:'
        ];
        
        // Add element counts
        if (this.xmlDataset.elementTypeCounts) {
            for (const [elementType, count] of this.xmlDataset.elementTypeCounts) {
                summary.push(`  ${elementType}: ${count} items`);
            }
        }
        
        // Add worksheet info
        if (Object.keys(this.xmlDataset.worksheets).length > 0) {
            summary.push('', 'Worksheets:');
            for (const [wsName, wsData] of Object.entries(this.xmlDataset.worksheets)) {
                summary.push(`  ${wsName}: ${wsData.length} records`);
            }
        }
        
        // Add flattened data info
        if (this.xmlDataset.data) {
            summary.push('', 'Array-Based Data Access:');
            Object.keys(this.xmlDataset.data).forEach(key => {
                const arrayLength = this.xmlDataset.data[key].length;
                summary.push(`  window.railMLData.${key}[index] - Array with ${arrayLength} items`);
            });
            
            // Show example access paths
            const dataKeys = Object.keys(this.xmlDataset.data);
            if (dataKeys.length > 0) {
                const firstKey = dataKeys[0];
                const firstArray = this.xmlDataset.data[firstKey];
                if (firstArray && firstArray.length > 0) {
                    const firstElement = firstArray[0];
                    summary.push('', 'Example Access:');
                    summary.push(`  window.railMLData.${firstKey}[0] - First ${firstElement.elementType}`);
                    
                    // Show available properties
                    const properties = Object.keys(firstElement).filter(key => key !== 'elementType' && key !== 'index');
                    if (properties.length > 0) {
                        summary.push(`  Available properties: ${properties.join(', ')}`);
                        if (firstElement.name) {
                            summary.push(`  Example: window.railMLData.${firstKey}[0].name = "${firstElement.name}"`);
                        }
                    }
                }
            }
        }
        
        datasetSummaryDiv.textContent = summary.join('\n');
        datasetInfoDiv.style.display = 'block';
    }
}

/**
 * Function to process operational trains and write output based on RailML Element Mapping.csv
 * @param {Function} callback - Optional callback function to execute for each operational train
 * @returns {Array|null} - Array of operational trains with variant elements or null if not available
 */
async function processOperationalTrains(callback = null) {
    // Check if window.railMLData exists
    if (!window.railMLData) {
        console.warn('window.railMLData is not available. Please load and convert a RailML file first.');
        return null;
    }

    // Check if operationalTrain data exists
    const operationalTrains = window.railMLData.operationalTrain || window.railMLData.operationalTrains;
    
    if (!operationalTrains || !Array.isArray(operationalTrains)) {
        console.warn('No operational trains found in the dataset.');
        return null;
    }

    console.log(`Processing ${operationalTrains.length} operational train(s)...`);

    // Use basic processing only
    return await processOperationalTrainsBasic(operationalTrains, callback);
}

function createBlankIntermediateNodeRow(trackName, arrivalTime, departureTime, nodeDataSet, sectionNumber, sectionName, platformName, cumulativeDistanceMetres, junctionMovement, sequence, previousTimeState) {
    const startInterBlankFieldWidth = 2;
    const interBlankFieldWidth = 4;

    const rnn = getNodeNumber(nodeDataSet, trackName);
 
    console.log('node number for track', trackName, ':', rnn, 'nodeDataSet', nodeDataSet);

    console.log(`Creating blank intermediate node row for track: ${trackName}, arrival: ${arrivalTime}, departure: ${departureTime}, sectionNumber: ${sectionNumber}, sectionName: ${sectionName}, platformName: ${platformName}, tripDistance: ${cumulativeDistanceMetres}, junctionMovement: ${junctionMovement}`);

    
    if (arrivalTime) {
        var arrivalTimeOriginal = secondsToTime(arrivalTime);
        var arrivalTimeConverted = convertTimeFormat(arrivalTimeOriginal);
        var derivedArrivalTime = arrivalTimeConverted ? arrivalTimeConverted.formattedTime : arrivalTimeOriginal;
    }
    if (departureTime) {
        var departureTimeOriginal = secondsToTime(departureTime);
        var departureTimeConverted = convertTimeFormat(departureTimeOriginal);
        var derivedDepartureTime = departureTimeConverted ? departureTimeConverted.formattedTime : departureTimeOriginal;
    }
    const arrivalFormattedTime = arrivalTimeConverted?.formattedTime;
    const departureFormattedTime = departureTimeConverted?.formattedTime;
    var departureTimeIncrementFlag = false;
    if (previousTimeState) {
        if (arrivalFormattedTime && previousTimeState.arrivalFormattedTime && arrivalFormattedTime <= previousTimeState.departureFormattedTime) {
            derivedArrivalTime = incrementFormattedTimeByOneTenth(previousTimeState.departureFormattedTime);
        }
        if (departureFormattedTime && previousTimeState.departureFormattedTime && departureFormattedTime <= previousTimeState.departureFormattedTime) {
            derivedDepartureTime = incrementFormattedTimeByOneTenth(previousTimeState.departureFormattedTime);
            departureTimeIncrementFlag = true;
        }
    }
    if (Number.isFinite(Number(sequence)) && !Number.isInteger(Number(sequence))) {
        if (!departureTimeIncrementFlag) {
            derivedDepartureTime = derivedArrivalTime;
        }
        else {
            derivedArrivalTime = derivedDepartureTime;
        }
    }
    const getTimeInTenths = (time) => {
        const match = /^(\d{2})(\d{2})(\d)$/.exec(String(time || ''));
        return match
            ? (Number(match[1]) * 60 + Number(match[2])) * 10 + Number(match[3])
            : null;
    };
    const arrivalTimeInTenths = getTimeInTenths(derivedArrivalTime);
    const departureTimeInTenths = getTimeInTenths(derivedDepartureTime);
    let dwellDuration = null;
    if (arrivalTimeInTenths !== null && departureTimeInTenths !== null) {
        dwellDuration = departureTimeInTenths - arrivalTimeInTenths;
        if (dwellDuration < 0) {
            dwellDuration += 24 * 60 * 10;
        }
    }
    const dwellTime = dwellDuration ? String(dwellDuration).padStart(3, ' ') : '   ';
    const stationName = String(trackName || '').trim().padEnd(4, ' ').slice(0, 4);
    const arrival = String(derivedArrivalTime || '').trim().padEnd(5, ' ').slice(0, 5);
    const departure = String(derivedDepartureTime || '').trim().padEnd(5, ' ').slice(0, 5);
    const normalizedSectionName = String(sectionName ?? '').padStart(4, ' ');
    const normalizedPlatformName = String(platformName ?? '').padStart(4, ' ');
    var tripDistance = String(Math.floor(cumulativeDistanceMetres / 100)).padStart(5, ' ');
    if (tripDistance < previousTimeState.tripDistance) {
        tripDistance = previousTimeState.tripDistance;
    }
    const JMovement = String(junctionMovement ?? '').padStart(4, ' ');
    console.log(`Blank intermediate node row created: startInterBlankFieldWidth=${startInterBlankFieldWidth}, interBlankFieldWidth=${interBlankFieldWidth}, stationName=${stationName}, arrival=${arrival}, arrivalTimeOriginal=${arrivalTimeOriginal}, arrivalTimeConverted=${arrivalTimeConverted?.formattedTime}, departure=${departure}, departureTimeOriginal=${departureTimeOriginal}, departureTimeConverted=${departureTimeConverted?.formattedTime}, junctionMovement=${JMovement}`);
    return {
        row: rnn + arrival + departure + ' '.repeat(startInterBlankFieldWidth) + dwellTime + sectionNumber + normalizedSectionName + normalizedPlatformName + tripDistance + JMovement + ' '.repeat(interBlankFieldWidth) + stationName,
        arrival,
        departure,
        tripDistance
    };
}

function getNodeNumber(data, shortName) {
    if (!Array.isArray(data) || !shortName) {
    return null;
    }
    
    const searchName = String(shortName).trim().toUpperCase();
    
    const match = data.find(
    row =>
    String(row.SHORT_NAME || '').trim().toUpperCase() === searchName
    );
    
    return match?.RNN ?? null;
}

/**
 * Basic processing without mapping file (fallback)
 */
async function processOperationalTrainsBasic(operationalTrains, callback) {
    const conversionContext = window.railMLConversionContext || {};
    const results = [];
    const tripData = [];
    const tripsWithoutComparisonItinerary = [];
    const tripProcessingErrors = [];
    const daysOfOperationsByCode = new Map();
    const speedBandByDldCode = new Map();
    if (window.electronAPI.getDaysOfOperationsRef) {
        try {
            const result = await window.electronAPI.getDaysOfOperationsRef();
            if (result?.success && Array.isArray(result.data)) {
                for (const entry of result.data) {
                    const code = String(entry.code ?? '').trim();
                    if (code && !daysOfOperationsByCode.has(code)) {
                        daysOfOperationsByCode.set(code, entry.dopRef);
                    }
                }
            } else {
                console.warn('Days-of-operation dataset load failed:', result?.message || 'Invalid dataset response');
            }
        } catch (error) {
            console.warn('Days-of-operation dataset load failed:', error.message);
        }
    }
    const getDaysOfOperationsRef = (code) => ({
        success: true,
        dopRef: daysOfOperationsByCode.get(String(code ?? '').trim()) ?? null
    });
    if (window.electronAPI.getTrainCarSpeedBand) {
        try {
            const result = await window.electronAPI.getTrainCarSpeedBand();
            if (result?.success && Array.isArray(result.data)) {
                for (const entry of result.data) {
                    const dldCode = String(entry.dldCode ?? '').trim();
                    if (dldCode && !speedBandByDldCode.has(dldCode)) {
                        speedBandByDldCode.set(dldCode, String(entry.dldSpeedBand ?? '').trim());
                    }
                }
            } else {
                console.warn('Train-car speed-band dataset load failed:', result?.message || 'Invalid dataset response');
            }
        } catch (error) {
            console.warn('Train-car speed-band dataset load failed:', error.message);
        }
    }
    const tripTypeCode = getTripTypeCode();
    const operationDate = getOperationDate();
    const networkDate = getNetworkDateFromProjects();
    const uniqueFileCode = getUniqueFileCode();
    let tripBody = {};
    var nodeData = [];
    
    tripBody.dldVer = `VER ${conversionContext.dldVersion || '03.20'}`;
    tripBody.ttbl = 'TTBL';
    tripBody.tripTypeCode = tripTypeCode;
    tripBody.operationDate = operationDate;
    tripBody.networkdate = networkDate;
    tripBody.networkOwner = 'RN01';
    tripBody.uniqueFileCode = uniqueFileCode;
    
    tripData.push(tripBody.dldVer);
    tripData.push(tripBody.ttbl + tripBody.tripTypeCode + tripBody.operationDate + tripBody.networkdate + tripBody.networkOwner + tripBody.uniqueFileCode);
    
    if (window.electronAPI.getNodeNumberRef) {
        try { 
            const result = await window.electronAPI.getNodeNumberRef();

            if (result?.success && Array.isArray(result.data)) {
                nodeData = result.data;
                console.log('Node data retrieved:', nodeData);                            
            } else {
                console.warn('Node dataset load failed:', result?.message || 'Invalid dataset response');
            }
        } catch (nodeNumberError) {
            console.warn(`Failed to get node number dataSet '${nodeData}':`, nodeNumberError.message);
        }
    }

    const totalTripCount = operationalTrains.reduce((total, train) => {
        const variants = train.operationalTrainVariant || train.operationTrainVariant || [];
        return total + (Array.isArray(variants) ? variants.length : 0);
    }, 0);
    let processedTripCount = 0;
    const reportTripProgress = (message) => {
        if (conversionContext.tripProgress) {
            conversionContext.tripProgress.processed = processedTripCount;
            conversionContext.tripProgress.total = totalTripCount;
        }
        if (totalTripCount === 0 || typeof conversionContext.reportProgress !== 'function') {
            return;
        }

        const progressStart = Number(conversionContext.progressStart) || 0;
        const progressEnd = Number(conversionContext.progressEnd) || 80;
        const fraction = processedTripCount / totalTripCount;
        const percentage = progressStart + (progressEnd - progressStart) * fraction;
        conversionContext.reportProgress(percentage, message);
    };

    reportTripProgress(`Processing trips: 0 of ${totalTripCount}`);

    for (const [index, train] of operationalTrains.entries()) {
        // Access operationalTrainVariant elements and their sub elements
        const operationalTrainVariants = train.operationalTrainVariant || train.operationTrainVariant || [];
        
        const processedTrain = {
            ...train,
            index: index,
            operationalTrainVariants: operationalTrainVariants,
            variantCount: operationalTrainVariants.length
        };

        // Process each operationalTrainVariant and its specific nested elements
        if (operationalTrainVariants.length > 0) {
            for (const [variantIndex, variant] of operationalTrainVariants.entries()) {
                reportTripProgress(`Processing trip ${processedTripCount + 1} of ${totalTripCount}`);
                await new Promise((resolve) => setTimeout(resolve, 0));

                const tripStartIndex = tripData.length;
                tripBody = {};
                try {
                console.log(`  Operational Train Variant ${variantIndex + 1}:`, {
                    id: variant.id || `variant_${variantIndex}`,
                    type: variant['xsi:type'] || 'N/A',
                    lifecycleState: variant.lifecycleState || 'N/A',
                    itineraryRef: variant.itineraryRef || 'N/A',
                    validityRef: variant.validityRef || 'N/A'
                });
                var resolvedValidityBitmask = getValidityBitmaskByRef(variant.validityRef);
                tripBody.validityRefId = variant.validityRef;
                tripBody.validityRef = resolvedValidityBitmask;
                tripBody.validityRefCode = resolvedValidityBitmask || variant.validityRef;
                if (tripBody.validityRef && window.electronAPI.getDaysOfOperationsRef) {
                    try {
                        const dopResult = getDaysOfOperationsRef(tripBody.validityRef);
                        if (dopResult && dopResult.success && dopResult.dopRef) {
                            tripBody.validityRef = dopResult.dopRef;
                        } else if (dopResult && dopResult.message) {
                            console.warn(`DOP lookup skipped for validity code '${tripBody.validityRef}': ${dopResult.message}`);
                        }
                    } catch (dopError) {
                        console.warn(`DOP lookup error for validity code '${tripBody.validityRef}':`, dopError.message);
                    }
                }
                tripBody.strt = 'STRT';
                tripBody.typecode = tripTypeCode;
                tripBody.OpDate = operationDate;
                tripBody.tripLeg = ' ';
                tripBody.speedBand = '1';
                tripBody.STN = 'STN ';
                tripBody.PRVDNXTD = '';
                tripBody.Via_Code = '  ';
                tripBody.activity = [];
                tripBody.noCars = '   ';
                tripBody.setType = ' ';
                tripBody.dldCode = ''

                // Process identifiers
                if (variant.identifiers && Array.isArray(variant.identifiers)) {
                    variant.identifiers.forEach((identifierGroup, idGroupIndex) => {
                        if (identifierGroup.identifier && Array.isArray(identifierGroup.identifier)) {
                            console.log(`    Identifiers (${identifierGroup.identifier.length}):`);
                            identifierGroup.identifier.forEach((identifier, idIndex) => {
                                const identifierLine = `[${idIndex}] Type: ${identifier.type}, Number: ${identifier.number}`;
                                console.log(`      ${identifierLine}`);
                                if (identifier.type === 'other:rosterDay') {tripBody.tripRunName = (identifier.number.length > 0 ? identifier.number.padStart(5, ' ') : 'N/A');}
                                if (identifier.type === 'OperationalTrainNumber') {tripBody.tripName = (identifier.number.length > 0 ? identifier.number.padStart(5, ' ') + '  ' : 'N/A');}
                            });
                        }
                    });
                }

                // Process operationalTrainSection
                if (variant.operationalTrainSection && Array.isArray(variant.operationalTrainSection)) {
                    console.log(`    Operational Train Sections (${variant.operationalTrainSection.length}):`);
                    variant.operationalTrainSection.forEach((section, sectionIndex) => {
                        console.log(`      Section [${sectionIndex}]:`, {
                            type: section['xsi:type'] || 'N/A',
                            categoryRef: section.categoryRef || 'N/A'
                        });
                        
                        const ttccategoryName = getCategoryNameByRef(section.categoryRef);
                        const ttcresolvedCategoryValue = mapTrainCategoryToCode(ttccategoryName || section.categoryRef);
                        tripBody.trainTypeCode = ttcresolvedCategoryValue;

                        // Process range within section
                        if (section.range && Array.isArray(section.range)) {
                            section.range.forEach((range, rangeIndex) => {
                                console.log(`        Range [${rangeIndex}]: ${range.start} -> ${range.end}`);
                            });
                        }

                        // Process additionalStopInfos
                        if (section.additionalStopInfos && Array.isArray(section.additionalStopInfos)) {
                            section.additionalStopInfos.forEach((stopInfoGroup) => {
                                if (stopInfoGroup.additionalStopInfo && Array.isArray(stopInfoGroup.additionalStopInfo)) {
                                    console.log(`        Additional Stop Infos (${stopInfoGroup.additionalStopInfo.length}):`);
                                    stopInfoGroup.additionalStopInfo.forEach((stopInfo, stopIndex) => {
                                        console.log(`          [${stopIndex}] bipRef: '${stopInfo.bipRef}' (type: ${typeof stopInfo.bipRef})`);
                                        var asi = 0;
                                        // Process activities within stop info
                                        if (stopInfo.activities && Array.isArray(stopInfo.activities)) {
                                            stopInfo.activities.forEach((activityGroup) => {
                                                if (activityGroup.activityOther && Array.isArray(activityGroup.activityOther)) {
                                                    activityGroup.activityOther.forEach((activity, actIndex) => {
                                                        const activityName = activity.name && activity.name[0] ? activity.name[0].name : 'N/A';
                                                        if (activityName === 'Stable') {
                                                            if (!tripBody.PRVDNXTD) {
                                                                tripBody.PRVDNXTD = 'NXTD';
                                                            }
                                                        }
                                                        else if (activityName === 'Start') {
                                                            if (!tripBody.PRVDNXTD) {
                                                                tripBody.PRVDNXTD = 'PRVD';
                                                            }
                                                        }
                                                        else if (activityName !== '' && activityName !== null  && activityName !== undefined) {
                                                            console.log(`   stopInfo.bipRef: '${stopInfo.bipRef}'  Other activity name: '${activityName}'`);
                                                            if (!tripBody.activity[asi]) {
                                                                tripBody.activity[asi] = {};
                                                            }
                                                            tripBody.activity[asi].type = activityName.charAt(0) + ' ';
                                                            tripBody.activity[asi].desc = activityName;
                                                             tripBody.activity[asi].bipref = stopInfo.bipRef;
                                                        }
                                                        else {
                                                            if (!tripBody.activity[asi]) {
                                                                tripBody.activity[asi] = {};
                                                            }
                                                            tripBody.activity[asi].type = '  ';
                                                            tripBody.activity[asi].desc = '';
                                                            tripBody.activity[asi].bipref = stopInfo.bipRef;
                                                        }
                                                        console.log(`            Activity [${actIndex}]: ${activity.id} - ${activityName}`);
                                                        console.log(`            Activity stored in tripBody.activity[${asi}] - [${stopInfo.bipRef}]`, tripBody.activity[asi]);
                                                    });
                                                }
                                            });
                                        }
                                        
                                        // Process notes within stop info
                                        if (stopInfo.notes && Array.isArray(stopInfo.notes)) {
                                            stopInfo.notes.forEach((notesGroup) => {
                                                if (notesGroup.note && Array.isArray(notesGroup.note)) {
                                                    console.log(`          Notes (${notesGroup.note.length}):`);
                                                    notesGroup.note.forEach((note, noteIndex) => {
                                                        // Extract note properties
                                                        const noteText = note.text && Array.isArray(note.text) && note.text[0] ? 
                                                                         note.text[0].text : '';
                                                        const noteType = note.type || '';
                                                        const noteScope = note.scope || '';
                                                        
                                                        console.log(`            Note [${noteIndex}] Type: ${noteType}, Scope: ${noteScope}, Text: ${noteText}`);
                                                        
                                                        // Store note information in activity object
                                                        if (!tripBody.activity[asi]) {
                                                            tripBody.activity[asi] = {};
                                                        }
                                                        tripBody.activity[asi].noteText = noteText;
                                                        tripBody.activity[asi].noteType = noteType;
                                                        tripBody.activity[asi].noteScope = noteScope;  
                                                        tripBody.activity[asi].bipref = stopInfo.bipRef;
                                                                                                               
                                                    });
                                                }
                                            });
                                        }
                                        
                                        asi++;//increment activity index for next entry
                                    });
                                }
                            });
                        }

                        // Process operationalTrainSectionPart
                        if (section.operationalTrainSectionPart && Array.isArray(section.operationalTrainSectionPart)) {
                            console.log(`        Section Parts (${section.operationalTrainSectionPart.length}):`);
                            section.operationalTrainSectionPart.forEach((part, partIndex) => {
                                console.log(`          [${partIndex}] ID: ${part.id}`);
                                if (part.formationInformation && Array.isArray(part.formationInformation)) {
                                    part.formationInformation.forEach((formation) => {
                                        console.log(`            Formation: speedProfileRef=${formation.speedProfileRef}, formationRef=${formation.formationRef}`);
                                        let tdesignatorEntry = getFormationDesignatorEntry(formation.formationRef);
                                        console.log(`              Designator Entry for formationRef ${formation.formationRef}: ${tdesignatorEntry}`);
                                        
                                        const designatorMatch = typeof tdesignatorEntry === 'string'
                                            ? tdesignatorEntry.trim().match(/^(\d+)\s*([A-Za-z]+)/)
                                            : null;
                                        if (designatorMatch) {
                                            const [, carCount, typeCodes] = designatorMatch;
                                            const firstAlphabet = typeCodes.match(/[A-Za-z]/);
                                            tripBody.noCars = carCount.padStart(3, '0');
                                            tripBody.setType = firstAlphabet ? firstAlphabet[0] : ' ';
                                            tripBody.dldCode = carCount + tripBody.setType;
                                            console.log(`              tripBody.noCars: ${tripBody.noCars}, tripBody.setType: ${tripBody.setType}`);
                                        } else {
                                            const trainOrderCount = getFormationTrainOrderCountById(formation.formationRef);
                                            if (trainOrderCount > 0) {
                                                tripBody.noCars = String(trainOrderCount).padStart(3, '0');
                                                tripBody.setType = ' ';
                                                tripBody.dldCode = String(trainOrderCount) + tripBody.setType;
                                            } else {
                                                console.warn(`              Invalid designator entry for ${formation.formationRef}: ${tdesignatorEntry}`);
                                            }
                                        }
                                        
                                    });
                                }
                            });
                        }

                        

                        // Process categoryRefs
                        if (section.categoryRefs && Array.isArray(section.categoryRefs)) {
                            section.categoryRefs.forEach((categoryRefGroup) => {
                                if (categoryRefGroup.categoryRef && Array.isArray(categoryRefGroup.categoryRef)) {
                                    console.log(` ln#2410       Category Refs (${categoryRefGroup.categoryRef.length}):`);
                                    categoryRefGroup.categoryRef.forEach((catRef, catIndex) => {
                                        const categoryName = getCategoryNameByRef(catRef.ref);
                                        const resolvedCategoryValue = categoryName || catRef.ref;

                                        console.log(` ln#2412          [${catIndex}] ${catRef.ref} -> ${resolvedCategoryValue}`);

                                        // Preserve the original reference while outputting readable category text.
                                        tripBody.tripStatusRef = catRef.ref;
                                        tripBody.tripStatusCode = resolvedCategoryValue;
                                    });
                                }
                            });
                        }
                    });
                }

                const matchedSpeedBand = speedBandByDldCode.get(String(tripBody.dldCode ?? '').trim());
                if (matchedSpeedBand) {
                    tripBody.speedBand = matchedSpeedBand;
                }

                if (tripBody.trainTypeCode === 'Fght') {
                    console.log(`Skipping freight trip variant ${variant.id || '(unknown)'}`);
                    processedTripCount += 1;
                    reportTripProgress(`Skipped freight trip ${processedTripCount} of ${totalTripCount}`);
                    continue;
                }

                // Process isLtpVariant
                if (variant.isLtpVariant && Array.isArray(variant.isLtpVariant)) {
                    console.log(`    LTP Variants (${variant.isLtpVariant.length}):`);
                    variant.isLtpVariant.forEach((ltpVariant, ltpIndex) => {
                        console.log(`      [${ltpIndex}] validityRef: ${ltpVariant.validityRef}`);
                    });
                }

                // Process notes
                if (variant.notes && Array.isArray(variant.notes)) {
                    variant.notes.forEach((noteGroup) => {
                        if (noteGroup.note && Array.isArray(noteGroup.note)) {
                            console.log(`    Notes (${noteGroup.note.length}):`);
                            noteGroup.note.forEach((note, noteIndex) => {
                                const noteText = note.text && note.text[0] ?
                                    String(note.text[0].text || '').padEnd(10, ' ') : '';
                                if (String(note.type || '').toUpperCase() === 'TDD') {
                                    const tddNoteText = note.text && note.text[0] ? String(note.text[0].text || '').trim() : '';
                                    if (tddNoteText) {
                                        const normalizedTddDirection = tddNoteText.toUpperCase();
                                        console.log(`        Normalized TDD Direction: ${normalizedTddDirection}`);
                                        if (normalizedTddDirection === 'DOWN' || normalizedTddDirection === 'DN') {
                                            tripBody.tripDirection = '1';
                                        } else if (normalizedTddDirection === 'UP') {
                                            tripBody.tripDirection = '2';
                                        }
                                        else {
                                            tripBody.tripDirection = '0'; // Default or unknown direction
                                        }
                                    }
                                }
                                if (String(note.type || '').toUpperCase() === 'VIA_CODE') {
                                    const viaCodeText = note.text && note.text[0] ? String(note.text[0].text || '').trim() : '';
                                    if (viaCodeText) {
                                        tripBody.Via_Code = viaCodeText.padStart(2, ' ').slice(-2);
                                    }
                                }
                                if (['STN', 'STN TW', 'STN WP', 'STN SWTT', 'STN D', 'STNF', 'Vide', 'GCR','STN DWTT','STN SOT','GM','TCR'].includes(note.type)) {
                                 tripBody.STN =  tripBody.STN + noteText; // Append note text to STN - need to retain padding per template requirements
                                }
                                console.log(`      [${noteIndex}] Type: ${note.type}, Text: ${noteText} + STN now: ${tripBody.STN}`);
                                
                                // Process note range if present
                                if (note.range && Array.isArray(note.range)) {
                                    note.range.forEach((range) => {
                                        console.log(`        Range: ${range.start} -> ${range.end}`);
                                    });
                                }
                            });
                        }
                    });
                }               

                // Build a lookup of itinerary point ID -> note text using note.range.start.
                const pointDirectionById = {};
                if (variant.notes && Array.isArray(variant.notes)) {
                    variant.notes.forEach((noteGroup) => {
                        if (!noteGroup.note || !Array.isArray(noteGroup.note)) {
                            return;
                        }

                        noteGroup.note.forEach((note) => {
                            const noteTextRaw = note.text && Array.isArray(note.text) && note.text[0]
                                ? String(note.text[0].text || '').trim()
                                : '';

                            if (!noteTextRaw || !note.range || !Array.isArray(note.range)) {
                                return;
                            }

                            note.range.forEach((range) => {
                                const startId = range && range.start ? String(range.start).trim() : '';
                                if (startId) {
                                    pointDirectionById[startId] = noteTextRaw;
                                }
                            });
                        });
                    });
                }

                var dayDuties = getOperationalConnectionsByVariantIdFeeder(variant.id);
                var ndd = [];
                var pdd = [];
                console.log(`    Connections for variant ${variant.id}: to get connector`, dayDuties);

                let connectorCount = 0;
                dayDuties.forEach((connection, index) => {                 
                    // Process connector operational train references
                    if (connection.connectionData.connector && Array.isArray(connection.connectionData.connector)) {
                        connection.connectionData.connector.forEach((connector, connectorIndex) => {
                            console.log(`Connector ${connectorCount++} (connection ${index}, local index ${connectorIndex}):`);
                            if (connector.operationalTrainReference && Array.isArray(connector.operationalTrainReference)) {
                                connector.operationalTrainReference.forEach((trainRef, refIndex) => {
                                    if (trainRef.trainVariantRef) {
                                        ndd.push(trainRef.trainVariantRef);
                                    }
                                    console.log("    ndd:", ndd);
                                });
                            }
                        });
                    }
                });

                dayDuties = getOperationalConnectionsByVariantIdConnector(variant.id);
                console.log(`    Connections for variant ${variant.id} to get feeder:`, dayDuties);

                let feederCount = 0;
                dayDuties.forEach((connection, index) => {
                                        
                    // Process feeder operational train references
                    if (connection.connectionData.feeder && Array.isArray(connection.connectionData.feeder)) {
                        connection.connectionData.feeder.forEach((feeder, feederIndex) => {
                            console.log(`Feeder ${feederCount++} (connection ${index}, local index ${feederIndex}):`);
                            if (feeder.operationalTrainReference && Array.isArray(feeder.operationalTrainReference)) {
                                feeder.operationalTrainReference.forEach((trainRef, refIndex) => {
                                    if (trainRef.trainVariantRef) {
                                        pdd.push(trainRef.trainVariantRef);
                                    }
                                    console.log("    pdd:", pdd);
                                });
                            }
                        });
                    }
                });


                var operationalTrainNDD = getFormationAndValidityRefsByVariantId(ndd[0]);
                tripBody.nDDTripName = (operationalTrainNDD  && tripBody.PRVDNXTD !== 'NXTD' ? (operationalTrainNDD[2] || 'STBL') : 'STBL'); // Assuming NDD trip name is at index 2 + 26 spaces suffix
                tripBody.nDDTripNameNxtd = (operationalTrainNDD  && (tripBody.PRVDNXTD === 'NXTD')) ? (operationalTrainNDD[2] || 'STBL') : 'STBL';
                tripBody.nDDnoCars = '  ';  // Default value if no designator entry is found
                var nDDValidity = (operationalTrainNDD ? (operationalTrainNDD[1] || '   ') : '   ') + '                          '; // validityRef is at index 1
                resolvedValidityBitmask = getValidityBitmaskByRef(nDDValidity);
                tripBody.nDDvalidityRefId = nDDValidity;
                tripBody.nDDvalidityRef = resolvedValidityBitmask;
                tripBody.nDDactivityCode = ' ';
                tripBody.nDDsidingCode = ' ';
                if (tripBody.nDDvalidityRef && window.electronAPI.getDaysOfOperationsRef) {
                    try {
                        const nDDDopResult = getDaysOfOperationsRef(tripBody.nDDvalidityRef);
                        if (nDDDopResult && nDDDopResult.success && nDDDopResult.dopRef) {
                            tripBody.nDDvalidityRef = nDDDopResult.dopRef;
                            tripBody.nDDvalidityRefNxdt = nDDDopResult.dopRef;
                        } else if (nDDDopResult && nDDDopResult.message) {
                            console.warn(`NDD DOP lookup skipped for validity code '${tripBody.nDDvalidityRef}': ${nDDDopResult.message}`);
                        }
                    } catch (nDDDopError) {
                        console.warn(`NDD DOP lookup error for validity code '${tripBody.nDDvalidityRef}':`, nDDDopError.message);
                    }
                }
                
                //if (tripBody.nDDvalidityRef === null || tripBody.nDDvalidityRef === undefined) {
                if (tripBody.nDDTripName === 'STBL') {
                    tripBody.nDDvalidityRef = tripBody.validityRef;
                    tripBody.nDDnoCars = tripBody.noCars.slice(1);
                } /* else {
                    tripBody.nDDvalidityRef = '   ';
                } */
                //}
                console.log(' tripBody.nDDvalidityRef:', resolvedValidityBitmask + ' - ' + tripBody.nDDvalidityRef);
                console.log(`    Operational Train NDD for variant ${variant.id}:`, operationalTrainNDD);
                if (ndd[0] && operationalTrainNDD && operationalTrainNDD[0] && operationalTrainNDD[0].length > 0) {
                    let formationRef = operationalTrainNDD[0][0]; // First formation ref from the array
                    let tdesignatorEntry = getFormationDesignatorEntry(formationRef);
                    console.log(`              Designator Entry for formationRef ${formationRef}: ${tdesignatorEntry}`);
                    if (tdesignatorEntry && tdesignatorEntry.length > 0) {
                        //tripBody.nDDnoCars = tdesignatorEntry.charAt(0).padStart(2, '0');   // First character padded to 2 chars (e.g., "08" from "8BC")
                    }
                }
                                        
                var operationalTrainPDD = getFormationAndValidityRefsByVariantId(pdd[0]);
                console.log(' tripBody.prvNXTD:', tripBody.PRVDNXTD);
                tripBody.pDDTripName = operationalTrainPDD && tripBody.PRVDNXTD !== 'PRVD'
                    ? (operationalTrainPDD[2] || 'STRT'): 'STRT'; // Assuming PDD trip name is at index 2
                tripBody.pDDTripNamePrvd = operationalTrainPDD && (tripBody.PRVDNXTD === 'PRVD')
                    ? (operationalTrainPDD[2] || '    '): '    ';                    
                console.log(' tripBody.pDDTripName:', tripBody.pDDTripName);
                console.log(' tripBody.pDDTripNamePrvd:', tripBody.pDDTripNamePrvd);
                tripBody.pDDnoCars = '  ';  // Default value if no designator entry is found
                var pDDValidity = (operationalTrainPDD ? (operationalTrainPDD[1] || '   ') : '   ') + '                          '; // validityRef is at index 1
                var resolvedPDDValidityBitmask = getValidityBitmaskByRef(pDDValidity);
                tripBody.pDDvalidityRefId = pDDValidity;
                tripBody.pDDvalidityRef = resolvedPDDValidityBitmask;
                tripBody.pDDactivityCode = ' ';
                tripBody.pDDsidingCode = ' ';
                if (tripBody.pDDvalidityRef && window.electronAPI.getDaysOfOperationsRef) {
                    try {
                        const pDDDopResult = getDaysOfOperationsRef(tripBody.pDDvalidityRef);
                        if (pDDDopResult && pDDDopResult.success && pDDDopResult.dopRef) {
                            tripBody.pDDvalidityRef = pDDDopResult.dopRef;
                            tripBody.pDDvalidityRefPrvd = pDDDopResult.dopRef;
                        } else if (pDDDopResult && pDDDopResult.message) {
                            console.warn(`PDD DOP lookup skipped for validity code '${tripBody.pDDvalidityRef}': ${pDDDopResult.message}`);
                        }
                    } catch (pDDDopError) {
                        console.warn(`PDD DOP lookup error for validity code '${tripBody.pDDvalidityRef}':`, pDDDopError.message);
                    }
                }
                
                if (tripBody.pDDTripName === 'STRT') {
                    tripBody.pDDvalidityRef = tripBody.validityRef;
                    tripBody.pDDnoCars = tripBody.noCars.slice(1);
                }
                console.log(' tripBody.pDDvalidityRef:', resolvedPDDValidityBitmask + ' - ' + tripBody.pDDvalidityRef);
                if (pdd[0] && operationalTrainPDD && operationalTrainPDD[0] && operationalTrainPDD[0].length > 0) {
                    let formationRef = operationalTrainPDD[0][0]; // First formation ref from the array
                    let tdesignatorEntry = getFormationDesignatorEntry(formationRef);
                    console.log(`              Designator Entry for formationRef ${formationRef}: ${tdesignatorEntry}`);
                    if (tdesignatorEntry && tdesignatorEntry.length > 0) {
                        //tripBody.pDDnoCars = tdesignatorEntry.charAt(0).padStart(2, '0');   // First character padded to 2 chars (e.g., "08" from "8BC")
                    }
                }
                console.log(`    Operational Train PDD for variant ${variant.id}:`, operationalTrainPDD);                

                tripBody.pDDTripName_1 = '    ';
                tripBody.pDDnoCars_1 = '  ';
                tripBody.pDDvalidityRef_1 = '   ';
                tripBody.pDDactivityCode_1 = ' ';
                tripBody.pDDsidingCode_1 = ' ';
                tripBody.pDDTripName_2 = '    ';
                tripBody.pDDnoCars_2 = '  ';
                tripBody.pDDvalidityRef_2 = '   ';
                tripBody.pDDactivityCode_2 = ' ';
                tripBody.pDDsidingCode_2 = ' ';

                if (pdd[1]) {
                    const operationalTrainPDD_1 = getFormationAndValidityRefsByVariantId(pdd[1]);
                    tripBody.pDDTripName_1 = operationalTrainPDD_1  && tripBody.PRVDNXTD !== 'PRVD'
                    ? (operationalTrainPDD_1[2] || 'STRT')
                    : 'STRT';
                    tripBody.pDDTripNamePrvd_1 = operationalTrainPDD_1 && (tripBody.PRVDNXTD === 'PRVD')
                    ? (operationalTrainPDD_1[2] || '    '): '    ';  
                    const pDDValidity_1 = (operationalTrainPDD_1 ? (operationalTrainPDD_1[1] || '   ') : '   ') + '                          ';
                    const resolvedPDDValidityBitmask_1 = getValidityBitmaskByRef(pDDValidity_1);
                    tripBody.pDDvalidityRef_1Id = pDDValidity_1;
                    tripBody.pDDvalidityRef_1 = resolvedPDDValidityBitmask_1;

                    if (tripBody.pDDvalidityRef_1 && window.electronAPI.getDaysOfOperationsRef) {
                        try {
                            const pDDDopResult_1 = getDaysOfOperationsRef(tripBody.pDDvalidityRef_1);
                            if (pDDDopResult_1 && pDDDopResult_1.success && pDDDopResult_1.dopRef) {
                                tripBody.pDDvalidityRef_1 = pDDDopResult_1.dopRef;
                                tripBody.pDDvalidityRefPrvd_1 = pDDDopResult_1.dopRef;
                            } else if (pDDDopResult_1 && pDDDopResult_1.message) {
                                console.warn(`PDD _1 DOP lookup skipped for validity code '${tripBody.pDDvalidityRef_1}': ${pDDDopResult_1.message}`);
                            }
                        } catch (pDDDopError_1) {
                            console.warn(`PDD _1 DOP lookup error for validity code '${tripBody.pDDvalidityRef_1}':`, pDDDopError_1.message);
                        }
                    }

                
                    if (tripBody.pDDTripName_1 === 'STRT') {
                        tripBody.pDDvalidityRef_1 = tripBody.validityRef;
                        tripBody.pDDnoCars_1 = tripBody.noCars.slice(1);
                    }

                    if (operationalTrainPDD_1 && operationalTrainPDD_1[0] && operationalTrainPDD_1[0].length > 0) {
                        const formationRef_1 = operationalTrainPDD_1[0][0];
                        const designatorEntry_1 = getFormationDesignatorEntry(formationRef_1);
                        console.log(`              Designator Entry for formationRef ${formationRef_1}: ${designatorEntry_1}`);
                        if (designatorEntry_1 && designatorEntry_1.length > 0) {
                            //tripBody.pDDnoCars_1 = designatorEntry_1.charAt(0).padStart(2, '0');
                        }
                    }

                    console.log(`    Operational Train PDD _1 for variant ${pdd[1]}:`, operationalTrainPDD_1);
                }

                if (pdd[2]) {
                    const operationalTrainPDD_2 = getFormationAndValidityRefsByVariantId(pdd[2]);
                    tripBody.pDDTripName_2 = operationalTrainPDD_2  && tripBody.PRVDNXTD !== 'PRVD'
                        ? (operationalTrainPDD_2[2] || 'STRT')
                        : 'STRT';
                    tripBody.pDDTripNamePrvd_2 = operationalTrainPDD_2 && (tripBody.PRVDNXTD === 'PRVD')
                        ? (operationalTrainPDD_2[2] || '    '): '    ';  
                    const pDDValidity_2 = (operationalTrainPDD_2 ? (operationalTrainPDD_2[1] || '   ') : '   ') + '                          ';
                    const resolvedPDDValidityBitmask_2 = getValidityBitmaskByRef(pDDValidity_2);
                    tripBody.pDDvalidityRef_2Id = pDDValidity_2;
                    tripBody.pDDvalidityRef_2 = resolvedPDDValidityBitmask_2;

                    if (tripBody.pDDvalidityRef_2 && window.electronAPI.getDaysOfOperationsRef) {
                        try {
                            const pDDDopResult_2 = getDaysOfOperationsRef(tripBody.pDDvalidityRef_2);
                            if (pDDDopResult_2 && pDDDopResult_2.success && pDDDopResult_2.dopRef) {
                                tripBody.pDDvalidityRef_2 = pDDDopResult_2.dopRef;
                                tripBody.pDDvalidityRefPrvd_2 = pDDDopResult_2.dopRef;
                            } else if (pDDDopResult_2 && pDDDopResult_2.message) {
                                console.warn(`PDD _2 DOP lookup skipped for validity code '${tripBody.pDDvalidityRef_2}': ${pDDDopResult_2.message}`);
                            }
                        } catch (pDDDopError_2) {
                            console.warn(`PDD _2 DOP lookup error for validity code '${tripBody.pDDvalidityRef_2}':`, pDDDopError_2.message);
                        }
                    }

                    //if (tripBody.pDDvalidityRef_2 === null || tripBody.pDDvalidityRef_2 === undefined) {
                    if (tripBody.pDDTripName_2 === 'STRT') {
                        tripBody.pDDvalidityRef_2 = tripBody.validityRef;
                        tripBody.pDDnoCars_2 = tripBody.noCars.slice(1);
                    } /* else {
                        tripBody.pDDvalidityRef_2 = '   ';
                    } */
                    //}

                    if (operationalTrainPDD_2 && operationalTrainPDD_2[0] && operationalTrainPDD_2[0].length > 0) {
                        const formationRef_2 = operationalTrainPDD_2[0][0];
                        const designatorEntry_2 = getFormationDesignatorEntry(formationRef_2);
                        console.log(`              Designator Entry for formationRef ${formationRef_2}: ${designatorEntry_2}`);
                        if (designatorEntry_2 && designatorEntry_2.length > 0) {
                            //tripBody.pDDnoCars_2 = designatorEntry_2.charAt(0).padStart(2, '0');
                        }
                    }

                    console.log(`    Operational Train PDD _2 for variant ${pdd[2]}:`, operationalTrainPDD_2);
                }

                tripBody.nDDTripName_1 = '    ';
                tripBody.nDDnoCars_1 = '  ';
                tripBody.nDDvalidityRef_1 = '   ';
                tripBody.nDDactivityCode_1 = ' ';
                tripBody.nDDsidingCode_1 = ' ';
                tripBody.nDDTripName_2 = '    ';
                tripBody.nDDnoCars_2 = '  ';
                tripBody.nDDvalidityRef_2 = '   ';
                tripBody.nDDactivityCode_2 = ' ';
                tripBody.nDDsidingCode_2 = ' ';

                if (ndd[1]) {
                    const operationalTrainNDD_1 = getFormationAndValidityRefsByVariantId(ndd[1]);
                    tripBody.nDDTripName_1 = operationalTrainNDD_1   && tripBody.PRVDNXTD !== 'NXTD'
                        ? (operationalTrainNDD_1[2] || 'STBL')
                        : 'STBL';
                    tripBody.nDDTripNameNxtd_1 = (operationalTrainNDD_1  && (tripBody.PRVDNXTD === 'NXTD' )) ? (operationalTrainNDD_1[2] || 'STBL') : 'STBL';
                    const nDDValidity_1 = (operationalTrainNDD_1 ? (operationalTrainNDD_1[1] || '   ') : '   ') + '                          ';
                    const resolvedNDDValidityBitmask_1 = getValidityBitmaskByRef(nDDValidity_1);
                    tripBody.nDDvalidityRef_1Id = nDDValidity_1;
                    tripBody.nDDvalidityRef_1 = resolvedNDDValidityBitmask_1;

                    if (tripBody.nDDvalidityRef_1 && window.electronAPI.getDaysOfOperationsRef) {
                        try {
                            const nDDDopResult_1 = getDaysOfOperationsRef(tripBody.nDDvalidityRef_1);
                            if (nDDDopResult_1 && nDDDopResult_1.success && nDDDopResult_1.dopRef) {
                                tripBody.nDDvalidityRef_1 = nDDDopResult_1.dopRef;
                                tripBody.nDDvalidityRefNxdt_1 = nDDDopResult_1.dopRef;
                            } else if (nDDDopResult_1 && nDDDopResult_1.message) {
                                console.warn(`NDD _1 DOP lookup skipped for validity code '${tripBody.nDDvalidityRef_1}': ${nDDDopResult_1.message}`);
                            }
                        } catch (nDDDopError_1) {
                            console.warn(`NDD _1 DOP lookup error for validity code '${tripBody.nDDvalidityRef_1}':`, nDDDopError_1.message);
                        }
                    }

                    //if (tripBody.nDDvalidityRef_1 === null || tripBody.nDDvalidityRef_1 === undefined) {
                    if (tripBody.nDDTripName_1 === 'STBL') {
                        tripBody.nDDvalidityRef_1 = tripBody.validityRef;
                        tripBody.nDDnoCars_1 = tripBody.noCars.slice(1);
                    } /* else {
                        tripBody.nDDvalidityRef_1 = '   ';
                    } */
                    //}

                    if (operationalTrainNDD_1 && operationalTrainNDD_1[0] && operationalTrainNDD_1[0].length > 0) {
                        const formationRef_1 = operationalTrainNDD_1[0][0];
                        const designatorEntry_1 = getFormationDesignatorEntry(formationRef_1);
                        console.log(`              Designator Entry for formationRef ${formationRef_1}: ${designatorEntry_1}`);
                        if (designatorEntry_1 && designatorEntry_1.length > 0) {
                            //tripBody.nDDnoCars_1 = designatorEntry_1.charAt(0).padStart(2, '0');
                        }
                    }

                    console.log(`    Operational Train NDD _1 for variant ${ndd[1]}:`, operationalTrainNDD_1);
                }

                if (ndd[2]) {
                    const operationalTrainNDD_2 = getFormationAndValidityRefsByVariantId(ndd[2]);
                    tripBody.nDDTripName_2 = operationalTrainNDD_2   && tripBody.PRVDNXTD !== 'NXTD'
                        ? (operationalTrainNDD_2[2] || 'STBL')
                        : 'STBL';
                    tripBody.nDDTripNameNxtd_2 = (operationalTrainNDD_2  && (tripBody.PRVDNXTD === 'NXTD')) ? (operationalTrainNDD_2[2] || 'STBL') : 'STBL';
                    const nDDValidity_2 = (operationalTrainNDD_2 ? (operationalTrainNDD_2[1] || '   ') : '   ') + '                          ';
                    const resolvedNDDValidityBitmask_2 = getValidityBitmaskByRef(nDDValidity_2);
                    tripBody.nDDvalidityRef_2Id = nDDValidity_2;
                    tripBody.nDDvalidityRef_2 = resolvedNDDValidityBitmask_2;

                    if (tripBody.nDDvalidityRef_2 && window.electronAPI.getDaysOfOperationsRef) {
                        try {
                            const nDDDopResult_2 = getDaysOfOperationsRef(tripBody.nDDvalidityRef_2);
                            if (nDDDopResult_2 && nDDDopResult_2.success && nDDDopResult_2.dopRef) {
                                tripBody.nDDvalidityRef_2 = nDDDopResult_2.dopRef;
                                tripBody.nDDvalidityRefNxdt_2 = nDDDopResult_2.dopRef;
                            } else if (nDDDopResult_2 && nDDDopResult_2.message) {
                                console.warn(`NDD _2 DOP lookup skipped for validity code '${tripBody.nDDvalidityRef_2}': ${nDDDopResult_2.message}`);
                            }
                        } catch (nDDDopError_2) {
                            console.warn(`NDD _2 DOP lookup error for validity code '${tripBody.nDDvalidityRef_2}':`, nDDDopError_2.message);
                        }
                    }

                    //if (tripBody.nDDvalidityRef_2 === null || tripBody.nDDvalidityRef_2 === undefined) {
                    if (tripBody.nDDTripName_2 === 'STBL') {
                        tripBody.nDDvalidityRef_2 = tripBody.validityRef;
                        tripBody.nDDnoCars_2 = tripBody.noCars.slice(1);
                    } /* else {
                        tripBody.nDDvalidityRef_2 = '   ';
                    } */
                    //}

                    if (operationalTrainNDD_2 && operationalTrainNDD_2[0] && operationalTrainNDD_2[0].length > 0) {
                        const formationRef_2 = operationalTrainNDD_2[0][0];
                        const designatorEntry_2 = getFormationDesignatorEntry(formationRef_2);
                        console.log(`              Designator Entry for formationRef ${formationRef_2}: ${designatorEntry_2}`);
                        if (designatorEntry_2 && designatorEntry_2.length > 0) {
                            //tripBody.nDDnoCars_2 = designatorEntry_2.charAt(0).padStart(2, '0');
                        }
                    }

                    console.log(`    Operational Train NDD _2 for variant ${ndd[2]}:`, operationalTrainNDD_2);
                }

                tripBody.trainGauge = '2';
                tripBody.tractionEnergyCode = '2';
                //tripBody.tripDirection = tripBody.tripDirection || '2';

                var baseItineraryRef = getBaseItineraryRef(variant.itineraryRef);
                if (baseItineraryRef) {
                    console.log('Base itinerary reference:', baseItineraryRef);
                } else {
                    console.log('No base itinerary reference found');
                }

                const comparisonTripName = String(tripBody.tripName || '').trim();
                const comparisonDaysOfOperation = String(tripBody.validityRefCode || '').trim();
                tripBody.intermediateNodes = [];

                if (comparisonTripName && comparisonDaysOfOperation && window.electronAPI.compareIntermediateNodes) {
                    try {
                        const comparisonResult = await window.electronAPI.compareIntermediateNodes([
                            {
                                trip_name: comparisonTripName,
                                days_of_operation: comparisonDaysOfOperation
                            }
                        ]);

                        if (!comparisonResult?.success) {
                            console.warn(`Intermediate-node comparison skipped for '${comparisonTripName}' and  '${comparisonDaysOfOperation}': ${comparisonResult?.message || 'Unknown error'}`);
                            if (String(comparisonResult?.message || '').includes('No itinerary found for the provided trip/day filter(s).')) {
                                tripsWithoutComparisonItinerary.push({
                                    trip_name: comparisonTripName,
                                    days_of_operation: comparisonDaysOfOperation,
                                    variant_id: variant.id || '',
                                    message: comparisonResult.message
                                });
                            }
                        } else {
                            const report = (comparisonResult.data?.report || []).find((entry) =>
                                String(entry.tripname || '').trim() === comparisonTripName &&
                                String(entry.status || '').trim() === 'GOOD_INTERMEDIATE_NODES_INSERTED'
                            );

                            if (report) {
                                tripBody.intermediateNodeReport = report;
                                tripBody.intermediateNodes = (comparisonResult.data?.rows || []).filter((row) =>
                                    String(row.tripname || '').trim() === comparisonTripName &&
                                    String(row.days_of_operation || '').trim() === comparisonDaysOfOperation
                                );
                                console.log(`Intermediate nodes loaded for '${comparisonTripName}' at ${comparisonResult.receivedAt}:`, tripBody.intermediateNodes);
                            } else {
                                console.log(`No successful intermediate-node report found for '${comparisonTripName}'.`);
                            }
                        }
                    } catch (comparisonError) {
                        console.warn(`Intermediate-node comparison failed for '${comparisonTripName}':`, comparisonError.message);
                    }
                }

                console.log('Constructed tripBody for this variant:', tripBody);
                console.log('tripBody.pDD details:', "tripBody.pDDTripName : " + tripBody.pDDTripName + " tripBody.pDDnoCars : " + tripBody.pDDnoCars + " tripBody.tripLeg : " + tripBody.tripLeg + " tripBody.pDDvalidityRef : " + tripBody.pDDvalidityRef  + " tripBody.pDDactivityCode : " + tripBody.pDDactivityCode + " tripBody.pDDsidingCode : " + tripBody.pDDsidingCode);
                /* console.log('length of tripBody.pDD details:', (tripBody.pDDTripName + tripBody.pDDnoCars + tripBody.tripLeg + tripBody.pDDvalidityRef  + tripBody.pDDactivityCode + tripBody.pDDsidingCode).length);
                console.log('length of individual tripBody.pDD details:', "tripBody.pDDTripName : " + (tripBody.pDDTripName).length + " tripBody.pDDnoCars : " + (tripBody.pDDnoCars).length + " tripBody.tripLeg : " + (tripBody.tripLeg).length + " tripBody.pDDvalidityRef : " + (tripBody.pDDvalidityRef).length  + " tripBody.pDDactivityCode : " + (tripBody.pDDactivityCode).length + " tripBody.pDDsidingCode : " + (tripBody.pDDsidingCode).length);
                console.log('tripBody.pDD_1 details:', tripBody.pDDTripName_1 + tripBody.pDDnoCars_1 + tripBody.tripLeg + tripBody.pDDvalidityRef_1  + tripBody.pDDactivityCode_1 + tripBody.pDDsidingCode_1);
                console.log('length of tripBody.pDD_1 details:', (tripBody.pDDTripName_1 + tripBody.pDDnoCars_1 + tripBody.tripLeg + tripBody.pDDvalidityRef_1  + tripBody.pDDactivityCode_1 + tripBody.pDDsidingCode_1).length);
                console.log('tripBody.pDD_2 details:', tripBody.pDDTripName_2 + tripBody.pDDnoCars_2 + tripBody.tripLeg + tripBody.pDDvalidityRef_2  + tripBody.pDDactivityCode_2 + tripBody.pDDsidingCode_2);
                console.log('length of tripBody.pDD_2 details:', (tripBody.pDDTripName_2 + tripBody.pDDnoCars_2 + tripBody.tripLeg + tripBody.pDDvalidityRef_2  + tripBody.pDDactivityCode_2 + tripBody.pDDsidingCode_2).length);
                console.log('tripBody.nDD details:', tripBody.nDDTripName + tripBody.nDDnoCars + tripBody.tripLeg + tripBody.nDDvalidityRef + tripBody.nDDactivityCode + tripBody.nDDsidingCode);
                console.log('length of tripBody.nDD details:', (tripBody.nDDTripName + tripBody.nDDnoCars + tripBody.tripLeg + tripBody.nDDvalidityRef + tripBody.nDDactivityCode + tripBody.nDDsidingCode).length);
                console.log('tripBody.nDD_1 details:', tripBody.nDDTripName_1 + tripBody.nDDnoCars_1 + tripBody.tripLeg + tripBody.nDDvalidityRef_1  + tripBody.nDDactivityCode_1 + tripBody.nDDsidingCode_1);
                console.log('length of tripBody.nDD_1 details:', (tripBody.nDDTripName_1 + tripBody.nDDnoCars_1 + tripBody.tripLeg + tripBody.nDDvalidityRef_1  + tripBody.nDDactivityCode_1 + tripBody.nDDsidingCode_1).length);
                console.log('tripBody.nDD_2 details:', tripBody.nDDTripName_2 + tripBody.nDDnoCars_2 + tripBody.tripLeg + tripBody.nDDvalidityRef_2  + tripBody.nDDactivityCode_2 + tripBody.nDDsidingCode_2);
                console.log('length of tripBody.nDD_2 details:', (tripBody.nDDTripName_2 + tripBody.nDDnoCars_2 + tripBody.tripLeg + tripBody.nDDvalidityRef_2  + tripBody.nDDactivityCode_2 + tripBody.nDDsidingCode_2).length); */

                if (tripBody.trainTypeCode !== 'Fght') {
                    if (conversionContext.dldVersion === '02.03') {
                        const formatV203Field = (value, length) => String(value ?? '').slice(0, length).padEnd(length, ' ');
                        const formatV203RunName = (value) => String(value ?? '').trim().slice(-4).padStart(4, ' ');
                        const v203LinkFields = [
                            [tripBody.pDDTripName, tripBody.pDDvalidityRef, tripBody.pDDactivityCode, tripBody.pDDsidingCode],
                            [tripBody.pDDTripName_1, tripBody.pDDvalidityRef_1, tripBody.pDDactivityCode_1, tripBody.pDDsidingCode_1],
                            [tripBody.pDDTripName_2, tripBody.pDDvalidityRef_2, tripBody.pDDactivityCode_2, tripBody.pDDsidingCode_2],
                            [tripBody.nDDTripName, tripBody.nDDvalidityRef, tripBody.nDDactivityCode, tripBody.nDDsidingCode],
                            [tripBody.nDDTripName_1, tripBody.nDDvalidityRef_1, tripBody.nDDactivityCode_1, tripBody.nDDsidingCode_1],
                            [tripBody.nDDTripName_2, tripBody.nDDvalidityRef_2, tripBody.nDDactivityCode_2, tripBody.nDDsidingCode_2]
                        ];
                        const v203Record = [
                            formatV203Field(tripBody.strt, 4),
                            formatV203RunName(tripBody.tripRunName),
                            formatV203Field(tripBody.tripName, 6),
                            formatV203Field(tripBody.speedBand, 1),
                            formatV203Field(tripBody.validityRef, 3),
                            formatV203Field(tripBody.trainTypeCode, 4),
                            formatV203Field(tripBody.tripStatusCode, 1),
                            formatV203Field(tripBody.noCars, 3),
                            formatV203Field(tripBody.setType, 1),
                            ...v203LinkFields.flatMap(([name, days, activity, siding]) => [
                                formatV203Field(name, 6),
                                formatV203Field(days, 3),
                                formatV203Field(activity, 1),
                                formatV203Field(siding, 1)
                            ]),
                            formatV203Field(tripBody.trainGauge, 1),
                            formatV203Field(tripBody.tractionEnergyCode, 1),
                            formatV203Field(tripBody.tripDirection, 1),
                            formatV203Field(tripBody.Via_Code, 2)
                        ].join('');
                        tripData.push(v203Record);
                    } else {
                        tripData.push(tripBody.strt + tripBody.tripRunName + tripBody.tripName + tripBody.tripLeg + tripBody.speedBand + tripBody.validityRef 
                            + tripBody.trainTypeCode + tripBody.tripStatusCode + tripBody.noCars + tripBody.setType 
                            + tripBody.pDDTripName + tripBody.pDDnoCars + tripBody.tripLeg + tripBody.pDDvalidityRef  + tripBody.pDDactivityCode + tripBody.pDDsidingCode
                            + tripBody.pDDTripName_1 + tripBody.pDDnoCars_1 + tripBody.tripLeg + tripBody.pDDvalidityRef_1  + tripBody.pDDactivityCode_1 + tripBody.pDDsidingCode_1
                            + tripBody.pDDTripName_2 + tripBody.pDDnoCars_2 + tripBody.tripLeg + tripBody.pDDvalidityRef_2  + tripBody.pDDactivityCode_2 + tripBody.pDDsidingCode_2
                            + tripBody.nDDTripName + tripBody.nDDnoCars + tripBody.tripLeg + tripBody.nDDvalidityRef + tripBody.nDDactivityCode + tripBody.nDDsidingCode
                            + tripBody.nDDTripName_1 + tripBody.nDDnoCars_1 + tripBody.tripLeg + tripBody.nDDvalidityRef_1  + tripBody.nDDactivityCode_1 + tripBody.nDDsidingCode_1
                            + tripBody.nDDTripName_2 + tripBody.nDDnoCars_2 + tripBody.tripLeg + tripBody.nDDvalidityRef_2  + tripBody.nDDactivityCode_2 + tripBody.nDDsidingCode_2
                            + tripBody.trainGauge + tripBody.tractionEnergyCode + tripBody.tripDirection //+ tripBody.Via_Code
                            );
                    }
                }
                if (String(tripBody.STN).trim() !== 'STN' && tripBody.trainTypeCode !== 'Fght') {
                    tripData.push(tripBody.STN);
                }

                 if (String(tripBody.pDDTripNamePrvd ?? '').trim() === '' || tripBody.pDDTripNamePrvd === 'STRT') {
                     tripBody.pDDTripNamePrvdDetails = ' '.repeat(15);
                 }
                 else{
                    tripBody.pDDTripNamePrvdDetails = ' T0' + tripBody.pDDTripNamePrvd + '   ' +  tripBody.pDDvalidityRefPrvd  +  tripBody.pDDvalidityRefPrvd;
                }
                 if (String(tripBody.pDDTripNamePrvd_1 ?? '').trim() === '' || tripBody.pDDTripNamePrvd_1 === 'STRT') {
                     tripBody.pDDTripNamePrvdDetails_1 = ' '.repeat(15);
                 }
                 else{
                    tripBody.pDDTripNamePrvdDetails_1 = ' T0' + tripBody.pDDTripNamePrvd_1 + '   ' +  tripBody.pDDvalidityRefPrvd_1  +  tripBody.pDDvalidityRefPrvd_1;
                }
                 if (String(tripBody.pDDTripNamePrvd_2 ?? '').trim() === '' || tripBody.pDDTripNamePrvd_2 === 'STRT') {
                     tripBody.pDDTripNamePrvdDetails_2 = ' '.repeat(15);
                 }
                 else{
                    tripBody.pDDTripNamePrvdDetails_2 = ' T0' + tripBody.pDDTripNamePrvd_2 + '   ' +  tripBody.pDDvalidityRefPrvd_2  +  tripBody.pDDvalidityRefPrvd_2;
                }
                 if (String(tripBody.nDDTripNameNxtd ?? '').trim() === '' || tripBody.nDDTripNameNxtd === 'STBL') {
                     tripBody.nDDTripNameNxtdDetails = ' '.repeat(15);
                 }
                 else{
                    tripBody.nDDTripNameNxtdDetails = ' T0' + tripBody.nDDTripNameNxtd + '   ' +  tripBody.nDDvalidityRefNxdt  +  tripBody.nDDvalidityRefNxdt;
                }
                 if (String(tripBody.nDDTripNameNxtd_1 ?? '').trim() === '' || tripBody.nDDTripNameNxtd_1 === 'STBL') {
                     tripBody.nDDTripNameNxtdDetails_1 = ' '.repeat(15);
                 }
                 else{
                    tripBody.nDDTripNameNxtdDetails_1 = ' T0' + tripBody.nDDTripNameNxtd_1 + '   ' +  tripBody.nDDvalidityRefNxdt_1  +  tripBody.nDDvalidityRefNxdt_1;
                }
                 if (String(tripBody.nDDTripNameNxtd_2 ?? '').trim() === '' || tripBody.nDDTripNameNxtd_2 === 'STBL') {
                     tripBody.nDDTripNameNxtdDetails_2 = ' '.repeat(15);
                 }
                 else{
                    tripBody.nDDTripNameNxtdDetails_2 = ' T0' + tripBody.nDDTripNameNxtd_2 + '   ' +  tripBody.nDDvalidityRefNxdt_2  +  tripBody.nDDvalidityRefNxdt_2;
                }

                if (tripBody.trainTypeCode !== 'Fght') {
                    if (tripBody.PRVDNXTD === 'PRVD' && String(tripBody.pDDTripNamePrvdDetails).trim() !== '') {
                        tripData.push(tripBody.PRVDNXTD + tripBody.pDDTripNamePrvdDetails  + tripBody.pDDTripNamePrvdDetails_1 + tripBody.pDDTripNamePrvdDetails_2);
                    }
                    else if (tripBody.PRVDNXTD === 'NXTD' && String(tripBody.nDDTripNameNxtdDetails).trim() !== '') {
                        tripData.push(tripBody.PRVDNXTD + tripBody.nDDTripNameNxtdDetails  + tripBody.nDDTripNameNxtdDetails_1 + tripBody.nDDTripNameNxtdDetails_2);
                    }
                }

                var itineraryPoints = getBaseItineraryPoints(baseItineraryRef);
                if (itineraryPoints && itineraryPoints.length > 0) {
                    console.log(`Itinerary points (${itineraryPoints.length}):`);

                    // Variable to track previous stopType for comparison
                    let previousStopType = null;
                    let previousNodeCode = " ";
                    let previousTrackSectionNumber = '   ';
                    let previousNonNumericTrackSectionName = '    ';
                    const previousItineraryTimeState = {};
                    let cumulativeTravelledDistance = 0;
                    let itineraryPointCounter = 0;
                    let intermediateNodeCursor = 0;
                    
                    previousItineraryTimeState.tripDistance = 0;//initiating trip distance for the first point
                    
                    // Loop through each itinerary point
                    itineraryPoints.forEach((point, pointIndex) => {
                        itineraryPointCounter += 1;
                        console.log(`Processing point [${pointIndex}]:`, {
                            id: point.id, 
                            locationRef: point.locationRef,
                            type: typeof point.id
                        });
                        /* console.log(`  Point [${pointIndex}]:`, {
                            index: point.index,
                            locationRef: point.locationRef,
                            arrivalTime: point.arrivalTime,
                            departureTime: point.departureTime,
                            elementType: point.elementType
                        }); */
                        
                        // Compare stopType with previous iteration
                        if (pointIndex === 0) {
                            // First iteration - assign the initial value
                            if (point.stopType) {
                                console.log(`Initial stopType for point [${pointIndex}]: ${point.stopType}`);
                                previousStopType = point.stopType;
                            }
                        } 
                        // Check if this is the last iteration and flag stopType presence
                        else if (pointIndex === itineraryPoints.length - 1) {
                            if (point.stopType) {
                                console.log(`Last point [${pointIndex}]: stopType is present - ${point.stopType}`);
                            } else {
                                console.log(`Last point [${pointIndex}]: stopType is NOT present - flagged as missing`);
                            }
                        }
                        else if (point.stopType && previousStopType) {
                            // Check for changes between isOperationalRU and isCommercial
                            if ((previousStopType === "isOperationalRU" && point.stopType === "isCommercial") ||
                                (previousStopType === "isCommercial" && point.stopType === "isOperationalRU")) {
                                console.log(`StopType changed from ${previousStopType} to ${point.stopType} at point [${pointIndex}]`);
                            }
                        }
                        
                        // Add any additional processing for each point here
                        if (point.locationRef) {
                           tripBody.locationRef = point.trackRef;
                           //var ownsTrackRef = getOwnsTrackRef(tripBody.locationRef);
                            /* if (ownsTrackRef) {
                                console.log('Owns track reference:', ownsTrackRef); // e.g., "st-2271"
                            } else {
                                console.log('No owns track reference found');
                            } */
                           var trackName = getTrackNameById(tripBody.locationRef);
                            tripBody.locationRef = trackName ? trackName : tripBody.locationRef;
                            tripBody.StationName = tripBody.locationRef;//placeholder for station name if needed in the future

                            const rnnValue = getNodeNumber(nodeData, tripBody.locationRef);
                            if (rnnValue) {
                                tripBody.locationRef = rnnValue;
                            }

                        }
                        const trackSectionDescription = point.trackRef
                            ? getTrackDescriptionById(point.trackRef)
                            : null;
                        tripBody.trackSectionName =
                            trackSectionDescription && String(trackSectionDescription).trim() !== ''
                                ? String(trackSectionDescription).padStart(4, ' ')
                                : "    ";
                        let arrivalFormattedTime = null;
                        if (point.arrivalTime) {
                            const arrivalTimeConverted = convertTimeFormat(point.arrivalTime);
                            arrivalFormattedTime = arrivalTimeConverted?.formattedTime || null;
                            tripBody.arrivalTime = arrivalFormattedTime || point.arrivalTime;
                            if (arrivalFormattedTime && previousItineraryTimeState.arrivalFormattedTime && arrivalFormattedTime <= previousItineraryTimeState.departureFormattedTime) {
                                tripBody.arrivalTime = incrementFormattedTimeByOneTenth(previousItineraryTimeState.departureFormattedTime);
                            }
                        }
                        let departureFormattedTime = null;
                        if (point.departureTime) {
                            const departureTimeConverted = convertTimeFormat(point.departureTime);
                            departureFormattedTime = departureTimeConverted?.formattedTime || null;
                            tripBody.departureTime = departureFormattedTime || point.departureTime;
                            if (departureFormattedTime && previousItineraryTimeState.departureFormattedTime && departureFormattedTime <= previousItineraryTimeState.departureFormattedTime) {
                                tripBody.departureTime = incrementFormattedTimeByOneTenth(previousItineraryTimeState.departureFormattedTime);
                            }
                        }
                        previousItineraryTimeState.arrivalFormattedTime = arrivalFormattedTime ? tripBody.arrivalTime : null;
                        previousItineraryTimeState.departureFormattedTime = departureFormattedTime ? tripBody.departureTime : null;
                        if (point.elementType) {
                            tripBody.elementType = point.elementType;
                        }
                        if (point.stopType) {
                            tripBody.stopType = point.stopType;
                        }
                        if (point.id) {
                            tripBody.bipid = point.id;
                            
                            // Find matching activity by bipref
                            const matchingActivities = [];
                            tripBody.activityType = '';
                            tripBody.activityDesc = '';
                            tripBody.annotation = '';
                            if (tripBody.activity && Array.isArray(tripBody.activity)) {
                                console.log(`Trying to match point.id: '${point.id}' with activities:`, tripBody.activity);
                                for (const [iActivityIndex, activity] of tripBody.activity.entries()) {
                                    console.log(`  Activity [${iActivityIndex}] bipref: '${activity.bipref}' (type: ${typeof activity.bipref})`);
                                    
                                    // Try exact match first
                                    if (activity.bipref === point.id) {
                                        matchingActivities.push(activity);
                                        console.log(`✓ Exact match found for point.id '${point.id}'`);
                                        continue;
                                    }
                                    
                                    // Try resolving bipref as a reference
                                    const resolvedId = resolveBipRef(activity.bipref, this);
                                    if (resolvedId && resolvedId === point.id) {
                                        matchingActivities.push(activity);
                                        console.log(`✓ Resolved match found for point.id '${point.id}' via bipref '${activity.bipref}'`);
                                        continue;
                                    }
                                    
                                    // Try matching with locationRef or other point properties
                                    if (point.locationRef && activity.bipref === point.locationRef) {
                                        matchingActivities.push(activity);
                                        console.log(`✓ LocationRef match found for point.id '${point.id}'`);
                                    }
                                }
                                
                                if (matchingActivities.length === 0) {
                                    console.log(`✗ No matching activity found for point.id '${point.id}'`);
                                    console.log(`Available bipref values: [${tripBody.activity.map(a => `'${a.bipref}'`).join(', ')}]`);
                                }
                            }
                            
                            // Extract activity type if found
                            for (const activity of matchingActivities) {
                                // Current RT allows publication symbols at arrival and departure only.
                                if (tripBody.activityType.length < 2) {
                                    tripBody.activityType = (tripBody.activityType + (activity.type ?? '')).slice(0, 2);
                                }
                                if (tripBody.activityDesc.length < 2) {
                                    tripBody.activityDesc = (tripBody.activityDesc + (activity.desc ?? '')).slice(0, 2);
                                }
                                const noteText = String(activity.noteText ?? '');
                                if (noteText.trim() !== '') {
                                    if (tripBody.annotation === '') {
                                        tripBody.annotation = 'New Annotation';
                                    }
                                    tripBody.annotation += ` |${noteText}`;
                                }
                                console.log(`Found matching activity for point ID ${point.id}: ${activity.type} - ${activity.desc}` + ` | Annotation: ${tripBody.annotation}`);
                            }
                            tripBody.activityType = tripBody.activityType || '  ';
                            tripBody.activityDesc = tripBody.activityDesc || '  ';

                            const directionText = pointDirectionById[String(point.id).trim()];
                            const normalizedDirectionText = directionText ? String(directionText).trim().toUpperCase() : '';
                            if (normalizedDirectionText === 'UP') {
                                tripBody.trackSectionNumber = '0002';
                            } else if (normalizedDirectionText === 'DOWN' || normalizedDirectionText === 'DN') {
                                tripBody.trackSectionNumber = '0001';
                            } else {
                                tripBody.trackSectionNumber = '   ';
                            }
                        }
                        if (point.routingCode) {
                            tripBody.routingCode = String(point.routingCode).padStart(4, ' ');
                        }

                        tripBody.nodeCode = " ";
                        if (pointIndex === 0) {
                            if (point.stopType === "isCommercial") {
                                tripBody.nodeCode = "P";
                            }
                            else if (point.stopType === "isOperationalRU") {
                                tripBody.nodeCode = "E";
                            }
                            else {
                                tripBody.nodeCode = "P"; 
                            }
                        } 
                        else if (previousStopType === "isOperationalRU" && point.stopType === "isCommercial" && point.elementType === "pass") {
                            tripBody.nodeCode = "P";
                        }
                        else if (previousStopType === "isOperationalRU" && point.stopType === "isCommercial" && point.elementType === "stop") {
                            tripBody.nodeCode = "D";
                        }
                        else if (previousStopType === "isCommercial" && point.stopType === "isOperationalRU" && point.elementType === "pass") {
                            tripBody.nodeCode = "#";
                        }
                        else if (previousStopType === "isCommercial" && point.stopType === "isOperationalRU" && point.elementType === "stop") {
                            tripBody.nodeCode = "E";
                        }
                        else if (pointIndex === itineraryPoints.length - 1) {
                            if (point.stopType) {tripBody.nodeCode = "D";}
                            else{tripBody.nodeCode = "S";}
                        }
                        if (String(tripBody.nodeCode).trim() === '' && pointIndex > 0) {
                            tripBody.nodeCode = previousNodeCode;
                        }
                        previousNodeCode = tripBody.nodeCode;
                        const dwellDuration = (tripBody.departureTime && tripBody.arrivalTime) ? (tripBody.departureTime - tripBody.arrivalTime) : null;
                        const dwellTime = dwellDuration ? String(dwellDuration).padStart(3, ' ') : '   ';
                        tripBody.dwellTime = dwellTime;//placeholder for dwell time calculation if needed in the future
                        tripBody.doubtfulFlag = " ";//placeholder for doubtful flag if needed in the future

                        const cumulativeDistanceBeforePoint = cumulativeTravelledDistance;
                        const pointTravelledDistance = Number.parseFloat(point.travelledDistance);
                        const roundedSegmentDistance = Number.isFinite(pointTravelledDistance)
                            ? Math.round(pointTravelledDistance / 100)
                            : null;

                        const isTrackSectionNumberEmpty = !tripBody.trackSectionNumber || String(tripBody.trackSectionNumber).trim() === '';
                        if (pointIndex === itineraryPoints.length - 1 && isTrackSectionNumberEmpty) {
                            tripBody.trackSectionNumber = previousTrackSectionNumber;
                        }

                        if (!tripBody.trackSectionNumber || String(tripBody.trackSectionNumber).trim() === '') {
                            tripBody.trackSectionNumber = "   ";
                        } else {
                            previousTrackSectionNumber = tripBody.trackSectionNumber;
                        }

                        // Assign platform first from the current track section name.
                        tripBody.platformName = tripBody.trackSectionName;

                        const normalizedPlatformName = String(tripBody.platformName || '').trim();
                        const isPlatformNameNumeric = normalizedPlatformName !== '' && /^\d+$/.test(normalizedPlatformName);
                        if (isPlatformNameNumeric) {
                            tripBody.platformName = normalizedPlatformName.padStart(4, ' ').replace(/0/g, '#');
                        }
                        tripBody.platformName = String(tripBody.platformName || '').padStart(4, ' ');

                        // If track section name is numeric, retain the previous non-numeric value.
                        const normalizedTrackSectionName = String(tripBody.trackSectionName || '').trim();
                        const isTrackSectionNameNumeric = normalizedTrackSectionName !== '' && /^\d+(\.\d+)?$/.test(normalizedTrackSectionName);
                        if (isTrackSectionNameNumeric) {
                            tripBody.trackSectionName = previousNonNumericTrackSectionName;
                        } else if (normalizedTrackSectionName !== '') {
                            previousNonNumericTrackSectionName = tripBody.trackSectionName;
                        }

                        // Write the previous cumulative value on this row, then carry it forward.
                        tripBody.tripDistance = String(Math.round(cumulativeTravelledDistance)).padStart(5, ' ');
                        const previousTripDistance = previousItineraryTimeState.tripDistance;
                        const hasPreviousTripDistance = previousTripDistance !== undefined &&
                            previousTripDistance !== null &&
                            String(previousTripDistance).trim() !== '';
                        if (hasPreviousTripDistance &&
                            Number(tripBody.tripDistance) < Number(previousTripDistance)) {
                            tripBody.tripDistance = previousItineraryTimeState.tripDistance;
                        }
                        previousItineraryTimeState.tripDistance = tripBody.tripDistance;

                        if (roundedSegmentDistance !== null) {
                            cumulativeTravelledDistance += roundedSegmentDistance;
                        }
                        tripBody.recoveryTime = "  ";//placeholder for recovery time calculation if needed in the future
                        //tripBody.StationName = tripBody.locationRef;//placeholder for station name if needed in the future


                        if (tripBody.trainTypeCode !== 'Fght') {
                            tripData.push(tripBody.locationRef + tripBody.arrivalTime + tripBody.departureTime + tripBody.nodeCode + tripBody.doubtfulFlag + 
                                tripBody.dwellTime + tripBody.trackSectionNumber + tripBody.trackSectionName + tripBody.platformName + tripBody.tripDistance + tripBody.routingCode
                            +  tripBody.activityType + tripBody.recoveryTime + tripBody.StationName + tripBody.annotation);
                        }

                        
                        const matchingIntermediateNodeIndex = tripBody.intermediateNodes.findIndex((node, nodeIndex) =>
                            nodeIndex >= intermediateNodeCursor &&
                            String(node.track_name || '').trim() === String(tripBody.StationName || '').trim() &&
                            Number.isInteger(Number(node.seq))
                        );

                        if (matchingIntermediateNodeIndex >= 0) {
                            intermediateNodeCursor = matchingIntermediateNodeIndex + 1;
                            let cumulativeIntermediateDistance = cumulativeDistanceBeforePoint * 100;
                            while (intermediateNodeCursor < tripBody.intermediateNodes.length) {
                                const intermediateNode = tripBody.intermediateNodes[intermediateNodeCursor];
                                const sequenceNumber = Number(intermediateNode.seq);
                                if (!Number.isFinite(sequenceNumber) || Number.isInteger(sequenceNumber)) {
                                    break;
                                }

                                const linkLengthMetres = Number.parseFloat(intermediateNode.link_length);
                                if (Number.isFinite(linkLengthMetres)) {
                                    cumulativeIntermediateDistance += linkLengthMetres;
                                }
                                const intermediateNodeRow = createBlankIntermediateNodeRow(intermediateNode.track_name, intermediateNode.arrival_time_seconds, intermediateNode.departure_time_seconds, nodeData, tripBody.trackSectionNumber, intermediateNode.track_designator, intermediateNode.platform_name, cumulativeIntermediateDistance, intermediateNode.junction_movement, intermediateNode.seq, previousItineraryTimeState);
                                if (tripBody.trainTypeCode !== 'Fght') {
                                    tripData.push(intermediateNodeRow.row);
                                }
                                itineraryPointCounter += 1;
                                intermediateNodeCursor += 1;
                                console.log('Processed intermediate node times: intermediateNodeRow.arrival', intermediateNodeRow.arrival, 'intermediateNodeRow.departure', intermediateNodeRow.departure, 'previousItineraryTimeState.arrivalFormattedTime', previousItineraryTimeState.arrivalFormattedTime, 'previousItineraryTimeState.departureFormattedTime', previousItineraryTimeState.departureFormattedTime);
                                previousItineraryTimeState.arrivalFormattedTime = intermediateNodeRow.arrival;
                                previousItineraryTimeState.departureFormattedTime = intermediateNodeRow.departure;
                                previousItineraryTimeState.tripDistance = intermediateNodeRow.tripDistance;
                            }
                        }
                        
                        // Update previousStopType for next iteration
                        if (point.stopType) {
                            previousStopType = point.stopType;
                        }
                    });

                    tripBody.itineraryPointCount = String(itineraryPointCounter).padStart(6, '0');
                } else {
                    throw new Error(`No itinerary points found for itinerary '${variant.itineraryRef || ''}' (base itinerary '${baseItineraryRef || ''}').`);
                }
                
                // Debug summary: Show all point IDs and available bipref values
                if (itineraryPoints && tripBody.activity) {
                    console.log('\n=== DEBUGGING SUMMARY ===');
                    console.log('Available point IDs:', itineraryPoints.map(p => `'${p.id}'`).join(', '));
                    console.log('Available bipref values:', tripBody.activity.map(a => `'${a.bipref}'`).join(', '));
                    
                    // Try to suggest matches
                    const unmatchedBipRefs = tripBody.activity.map(a => a.bipref).filter(bipref => 
                        !itineraryPoints.some(p => p.id === bipref)
                    );
                    if (unmatchedBipRefs.length > 0) {
                        console.log('Unmatched bipref values:', unmatchedBipRefs.join(', '));
                        
                        // Try to find potential matches by checking if bipRef is part of point ID
                        unmatchedBipRefs.forEach(bipref => {
                            const potentialMatches = itineraryPoints.filter(p => 
                                p.id && (p.id.includes(bipref) || p.locationRef === bipref)
                            );
                            if (potentialMatches.length > 0) {
                                console.log(`Potential matches for '${bipref}':`, potentialMatches.map(p => `ID:'${p.id}', locationRef:'${p.locationRef}'`));
                            }
                        });
                    }
                    console.log('========================\n');
                }

                tripBody.End = "END";
                tripBody.lastUpdate = formatDateToYYYYMMDD(new Date().toISOString());

                tripData.push(tripBody.End + ' ' + tripBody.itineraryPointCount + tripBody.lastUpdate);
                processedTripCount += 1;
                reportTripProgress(`Processed trip ${processedTripCount} of ${totalTripCount}`);
                } catch (error) {
                    tripData.length = tripStartIndex;
                    const failure = {
                        trip_name: String(tripBody.tripName || '').trim(),
                        train_id: train.id || '',
                        variant_id: variant?.id || '',
                        train_index: index + 1,
                        variant_index: variantIndex + 1,
                        itinerary_ref: variant?.itineraryRef || '',
                        validity_ref: variant?.validityRef || '',
                        message: error.message || String(error)
                    };
                    tripProcessingErrors.push(failure);
                    console.error('Trip processing failed:', failure);
                    reportTripProgress(`Processed trip ${processedTripCount} of ${totalTripCount} | Failed: ${tripProcessingErrors.length}`);
                }
            }

        }

        if (callback && typeof callback === 'function') {
            const result = callback(processedTrain, index);
            if (result !== undefined) {
                results.push(result);
            }
        } else {
            // Default behavior - log train information with operational train variants
            console.log(`Operational Train ${index + 1}:`, {
                id: train.id || train.operationalTrainId || 'N/A',
                name: train.name || 'N/A',
                trainNumber: train.trainNumber || 'N/A',
                type: train.type || train.trainType || 'N/A',
                variantCount: operationalTrainVariants.length
            });
            
            results.push(processedTrain);
        }
    }

    if (tripsWithoutComparisonItinerary.length > 0) {
        console.warn(`Intermediate-node comparison: ${tripsWithoutComparisonItinerary.length} trip(s) skipped because no itinerary was found.`);
        console.table(tripsWithoutComparisonItinerary);
    }
    if (tripProcessingErrors.length > 0) {
        console.warn(`Trip processing: ${tripProcessingErrors.length} variant(s) failed.`);
        console.table(tripProcessingErrors);
    }

    // Write identifier data to .dld file
    if (tripData.length > 0) {
        let outputPath = window.dldOutputPath;
        if (!outputPath) {
            const downloadsPath = await window.electronAPI.getDownloadsPath();
            const separator = downloadsPath.includes('\\') ? '\\' : '/';
            outputPath = `${downloadsPath}${separator}identifiers.dld`;
        }
        if (conversionContext.dldVersion === '02.03') {
            outputPath = outputPath.replace(/\.dld$/i, '.v2.03.dld');
        }
        try {
            const dldContent = tripData.join('\n');
            await window.electronAPI.writeFile(outputPath, dldContent);
            console.log('Identifier data written to identifiers.dld');
        } catch (error) {
            console.error('Error writing identifier data to file:', error);
        }

        try {
            const sourceFileName = conversionContext.selectedFileMetadata?.fileName
                || (conversionContext.selectedFilePath || '').split(/[\\\/]/).pop()
                || 'unknown';
            const timetableFileName = sourceFileName.replace(/\.[^.]+$/, '');
            const outputDirectory = outputPath.slice(0, Math.max(outputPath.lastIndexOf('\\'), outputPath.lastIndexOf('/')) + 1);
            const errorLogPath = `${outputDirectory}intermediate-nodeTripsErrorLog_${timetableFileName}.txt`;
            const errorLogContent = [
                `Timetable file: ${sourceFileName}`,
                `Trips skipped because no itinerary was found: ${tripsWithoutComparisonItinerary.length}`,
                '',
                ...tripsWithoutComparisonItinerary.map((trip) => [
                    `Trip: ${trip.trip_name}`,
                    `Days of operation: ${trip.days_of_operation}`,
                    `Variant ID: ${trip.variant_id}`,
                    `Message: ${trip.message}`
                ].join('\n'))
            ].join('\n\n');
            await window.electronAPI.writeFile(errorLogPath, errorLogContent);
            conversionContext.reportLogFile?.({
                label: 'Intermediate-node comparison log',
                filePath: errorLogPath,
                summary: `Trips skipped (no itinerary): ${tripsWithoutComparisonItinerary.length}`
            });
            console.log(`Intermediate-node trip error log written to ${errorLogPath}`);
        } catch (error) {
            conversionContext.reportLogFile?.({ label: 'Intermediate-node comparison log', error: error.message });
            console.error('Error writing intermediate-node trip error log:', error);
        }

        try {
            const sourceFileName = conversionContext.selectedFileMetadata?.fileName
                || (conversionContext.selectedFilePath || '').split(/[\\\/]/).pop()
                || 'unknown';
            const timetableFileName = sourceFileName.replace(/\.[^.]+$/, '');
            const outputDirectory = outputPath.slice(0, Math.max(outputPath.lastIndexOf('\\'), outputPath.lastIndexOf('/')) + 1);
            const errorLogPath = `${outputDirectory}tripProcessingErrorLog_${timetableFileName}.txt`;
            const errorLogContent = [
                `Timetable file: ${sourceFileName}`,
                `Total trip variants: ${totalTripCount}`,
                `Trips processed: ${processedTripCount}`,
                `Trips not processed: ${tripProcessingErrors.length}`,
                ...tripProcessingErrors.map((trip) => [
                    `Trip: ${trip.trip_name || '(unavailable)'}`,
                    `Train ID: ${trip.train_id}`,
                    `Variant ID: ${trip.variant_id}`,
                    `Train index: ${trip.train_index}; Variant index: ${trip.variant_index}`,
                    `Itinerary reference: ${trip.itinerary_ref}`,
                    `Validity reference: ${trip.validity_ref}`,
                    `Error: ${trip.message}`
                ].join('\n'))
            ].join('\n\n');
            await window.electronAPI.writeFile(errorLogPath, errorLogContent);
            conversionContext.reportLogFile?.({
                label: 'Trip processing error log',
                filePath: errorLogPath,
                summary: `Total variants: ${totalTripCount} | Processed: ${processedTripCount} | Failed: ${tripProcessingErrors.length}`
            });
            console.log(`Trip processing error log written to ${errorLogPath}`);
        } catch (error) {
            conversionContext.reportLogFile?.({ label: 'Trip processing error log', error: error.message });
            console.error('Error writing trip processing error log:', error);
        }
    }

    return results;
}

/**
 * Get designator entry value from formations based on formation ID
 * @param {string} formationId - The formation ID to search for
 * @returns {string|null} - The designator entry value or null if not found
 */
function getFormationDesignatorEntry(formationId) {
    if (!window.railMLData || !window.railMLData.formations) {
        console.warn('window.railMLData.formations is not available');
        return null;
    }

    const formationsArray = window.railMLData.formations;
    
    for (const formationGroup of formationsArray) {
        if (formationGroup.formation && Array.isArray(formationGroup.formation)) {
            for (const formation of formationGroup.formation) {
                if (formation.id === formationId) {
                    // Found matching formation, now get designator entry
                    if (formation.designator && Array.isArray(formation.designator) && formation.designator.length > 0) {
                        const designator = formation.designator[0];
                        if (designator.entry) {
                            return designator.entry;
                        }
                    }
                    // Formation found but no designator entry
                    return null;
                }
            }
        }
    }
    
    // Formation ID not found
    console.warn(`Formation with ID '${formationId}' not found`);
    return null;
}

function getFormationTrainOrderCountById(formationId) {
    if (!formationId || !Array.isArray(window.railMLData?.formations)) {
        return 0;
    }

    for (const formationGroup of window.railMLData.formations) {
        const formation = formationGroup.formation?.find((entry) => entry.id === formationId);
        if (formation) {
            return Array.isArray(formation.trainOrder) ? formation.trainOrder.length : 0;
        }
    }

    return 0;
}

/**
 * Get all available formation IDs and their designator entries
 * @returns {Array} - Array of objects with id and designatorEntry properties
 */
function getAllFormationDesignators() {
    if (!window.railMLData || !window.railMLData.formations) {
        console.warn('window.railMLData.formations is not available');
        return [];
    }

    const result = [];
    const formationsArray = window.railMLData.formations;
    
    for (const formationGroup of formationsArray) {
        if (formationGroup.formation && Array.isArray(formationGroup.formation)) {
            for (const formation of formationGroup.formation) {
                const designatorEntry = formation.designator && 
                    Array.isArray(formation.designator) && 
                    formation.designator.length > 0 && 
                    formation.designator[0].entry ? 
                    formation.designator[0].entry : null;
                
                result.push({
                    id: formation.id,
                    designatorEntry: designatorEntry,
                    length: formation.length,
                    speed: formation.speed,
                    totalWeight: formation.totalWeight
                });
            }
        }
    }
    
    return result;
}

/**
 * Resolve a category reference ID to category name text.
 * @param {string} categoryRef - Category reference (e.g., "tt-30")
 * @returns {string|null} - Category name (category.name[].name) or null when unavailable
 */
function getCategoryNameByRef(categoryRef) {
    if (!categoryRef) {
        return null;
    }

    if (!window.railMLData) {
        console.warn('window.railMLData is not available');
        return null;
    }

    const categories = [];

    // Common flattened shape: railMLData.category = [{ id, name: [{ name: "..." }] }]
    if (Array.isArray(window.railMLData.category)) {
        categories.push(...window.railMLData.category);
    }

    // Alternative shape: railMLData.categories may directly be category objects.
    if (Array.isArray(window.railMLData.categories)) {
        window.railMLData.categories.forEach((entry) => {
            if (!entry) {
                return;
            }

            if (Array.isArray(entry.category)) {
                categories.push(...entry.category);
            } else {
                categories.push(entry);
            }
        });
    }

    if (categories.length === 0) {
        console.warn('No categories found in window.railMLData');
        return null;
    }

    const category = categories.find((item) => item && item.id === categoryRef);
    if (!category) {
        console.warn(`Category with ID '${categoryRef}' not found`);
        return null;
    }

    // Expected shape from sample: category.name = [{ name: "..." }]
    if (Array.isArray(category.name)) {
        const namedEntry = category.name.find((nameItem) =>
            nameItem && typeof nameItem.name === 'string' && nameItem.name.trim() !== ''
        );

        if (namedEntry) {
            return namedEntry.name;
        }
    }

    if (typeof category.name === 'string' && category.name.trim() !== '') {
        return category.name;
    }

    console.warn(`Category with ID '${categoryRef}' found but no valid name value`);
    return null;
}

/**
 * Map category text to required short train type code.
 * @param {string} categoryValue - Category text/value to map
 * @returns {string} - Mapped code when known, otherwise the original value
 */
function mapTrainCategoryToCode(categoryValue) {
    if (!categoryValue || typeof categoryValue !== 'string') {
        return categoryValue;
    }

    const normalizedValue = categoryValue.trim().toLowerCase().replace(/\s+/g, ' ');
    const categoryCodeMap = {
        'empty cars': 'Emty',
        'exchange cars': 'Exch',
        'express passenger train': 'Exp',
        'freight train': 'Fght',
        'light engine(s)': 'Loco',
        'passenger train': 'Pass',
        'road coach': 'RdCh',
        'special train': 'Spcl',
        'track machine': 'TMch',
        'track maintenance train': 'WTrn',
        'trial train': 'Tr/T',
        'mechanised track patrol': 'I-TP',
        'Hi-Rail Vehicle': 'I-HR',
        'AK Track Recording Cars': 'I-AK'
    };

    return categoryCodeMap[normalizedValue] || categoryValue;
}

/**
 * Resolve variant.validityRef to first 7-day bitmask by matching validity.id.
 * @param {string} validityRef - Variant validity reference ID
 * @returns {string|null} - First 7 characters of bitmask or null when unavailable
 */
function getValidityBitmaskByRef(validityRef) {
    if (!validityRef) {
        return null;
    }

    const trimmedValidityRef = typeof validityRef === 'string' ? validityRef.trim() : validityRef;
    if (!trimmedValidityRef) {
        return null;
    }

    if (!window.railMLData) {
        console.warn('window.railMLData is not available');
        return null;
    }

    const validities = [];

    // Common flattened shape: railMLData.validity = [{ id, bitmaskValidity: [{ bitmask }] }]
    if (Array.isArray(window.railMLData.validity)) {
        validities.push(...window.railMLData.validity);
    }

    // Alternative grouped shape: railMLData.validities may contain validity arrays.
    if (Array.isArray(window.railMLData.validities)) {
        window.railMLData.validities.forEach((entry) => {
            if (!entry) {
                return;
            }

            if (Array.isArray(entry.validity)) {
                validities.push(...entry.validity);
            } else {
                validities.push(entry);
            }
        });
    }

    if (validities.length === 0) {
        console.warn('No validity records found in window.railMLData');
        return null;
    }

    const validity = validities.find((item) => item && item.id === trimmedValidityRef);
    if (!validity) {
        console.warn(`Validity with ID '${trimmedValidityRef}' not found`);
        return null;
    }

    if (Array.isArray(validity.bitmaskValidity)) {
        const bitmaskEntry = validity.bitmaskValidity.find((entry) =>
            entry && typeof entry.bitmask === 'string' && entry.bitmask.trim() !== ''
        );
        if (bitmaskEntry) {
            return getFirstWeekBitmask(bitmaskEntry.bitmask, bitmaskEntry.fromDate, validityRef);
        }
    }

    if (validity.bitmaskValidity && typeof validity.bitmaskValidity.bitmask === 'string') {
        return getFirstWeekBitmask(validity.bitmaskValidity.bitmask, validity.bitmaskValidity.fromDate, trimmedValidityRef);
    }

    console.warn(`Validity with ID '${trimmedValidityRef}' found but no bitmask value`);
    return null;
}

/**
 * Get the first 7 characters from a validity bitmask and log the weekday anchor from fromDate.
 * @param {string} bitmask - Full validity bitmask string
 * @param {string} fromDate - Date string used as bitmask anchor (YYYY-MM-DD)
 * @param {string} validityRef - Validity reference for logging context
 * @returns {string|null} - Weekday mask string in SMTWTFS format using '.' for non-running days
 */
function getFirstWeekBitmask(bitmask, fromDate, validityRef) {
    if (!bitmask || typeof bitmask !== 'string') {
        return null;
    }

    const weeklyBitmask = bitmask.trim().slice(0, 7);
    if (weeklyBitmask.length === 0) {
        return null;
    }

    const weekdayMask = convertWeeklyBitmaskToWeekdayMask(weeklyBitmask, fromDate);

    if (fromDate) {
        const date = new Date(fromDate);
        if (!Number.isNaN(date.getTime())) {
            const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            const weekdayName = weekdayNames[date.getUTCDay()];
            console.log(`Validity '${validityRef}' starts on ${weekdayName} (${fromDate}); first 7-bit mask: ${weeklyBitmask}; weekday mask: ${weekdayMask}`);
        }
    }

    return weekdayMask;
}

/**
 * Convert a 7-bit weekly mask anchored to fromDate to a Sunday..Saturday marker string.
 * Example: 1111100 starting on Monday -> .MTWTF.
 * @param {string} weeklyBitmask - 7-character bitmask where 1 means runs and 0 means no run
 * @param {string} fromDate - First bit's calendar date (YYYY-MM-DD); defaults to Sunday when unavailable
 * @returns {string} - Day marker string where 0 becomes '.' and 1 becomes day initial
 */
function convertWeeklyBitmaskToWeekdayMask(weeklyBitmask, fromDate) {
    const dayInitials = 'SMTWTFS';
    const normalizedMask = (weeklyBitmask || '').padEnd(7, '0').slice(0, 7);
    const anchorDate = fromDate ? new Date(fromDate) : null;
    const startDay = anchorDate && !Number.isNaN(anchorDate.getTime()) ? anchorDate.getUTCDay() : 0;

    return dayInitials
        .split('')
        .map((dayInitial, dayIndex) => normalizedMask[(dayIndex - startDay + 7) % 7] === '1' ? dayInitial : '.')
        .join('');
}

/**
 * Get ownsTrack reference from operational point based on location reference
 * @param {string} locationRef - The location reference (operational point ID) to search for
 * @returns {string|null} - The ownsTrack ref value or null if not found
 */
function getOwnsTrackRef(locationRef) {
    if (!window.railMLData || !window.railMLData.functionalInfrastructure) {
        console.warn('window.railMLData.functionalInfrastructure is not available');
        return null;
    }

    const functionalInfrastructure = window.railMLData.functionalInfrastructure;
    if (!Array.isArray(functionalInfrastructure) || functionalInfrastructure.length === 0) {
        console.warn('window.railMLData.functionalInfrastructure is not a valid array');
        return null;
    }

    // Access functionalInfrastructure[0].operationalPoints[0].operationalPoint
    const infraElement = functionalInfrastructure[0];
    if (!infraElement.operationalPoints || !Array.isArray(infraElement.operationalPoints) || infraElement.operationalPoints.length === 0) {
        console.warn('operationalPoints is not available in functionalInfrastructure');
        return null;
    }

    const operationalPointsElement = infraElement.operationalPoints[0];
    if (!operationalPointsElement.operationalPoint || !Array.isArray(operationalPointsElement.operationalPoint)) {
        console.warn('operationalPoint array is not available in operationalPoints');
        return null;
    }

    // Search for the operational point with matching ID
    const operationalPoints = operationalPointsElement.operationalPoint;
    for (const opPoint of operationalPoints) {
        if (opPoint.id === locationRef) {
            // Found matching operational point, now get ownsTrack ref
            if (opPoint.opEquipment && Array.isArray(opPoint.opEquipment) && opPoint.opEquipment.length > 0) {
                const equipment = opPoint.opEquipment[0];
                if (equipment.ownsTrack && Array.isArray(equipment.ownsTrack) && equipment.ownsTrack.length > 0) {
                    const ownsTrack = equipment.ownsTrack[0];
                    if (ownsTrack.ref) {
                        return ownsTrack.ref;
                    }
                }
            }
            // Operational point found but no ownsTrack ref
            console.warn(`Operational point with ID '${locationRef}' found but no ownsTrack ref available`);
            return null;
        }
    }

    // Operational point ID not found
    console.warn(`Operational point with ID '${locationRef}' not found`);
    return null;
}

/**
 * Helper function to resolve bipref values to actual operational point IDs
 * @param {string} bipRef - The bipref value to resolve
 * @param {Object} converter - The converter instance with idIndex
 * @returns {string|null} - The resolved ID or null if not found
 */
function resolveBipRef(bipRef, converter) {
    const idIndex = converter?.idIndex || window.railMLDldIdIndex;
    if (!bipRef || !idIndex) {
        return null;
    }
    
    // First, try direct lookup in idIndex
    if (idIndex.has(bipRef)) {
        const elements = idIndex.get(bipRef);
        if (typeof elements === 'string') {
            return elements;
        }
        if (elements && elements.length > 0) {
            const resolvedId = elements[0].node.getAttribute('id');
            console.log(`Resolved bipRef '${bipRef}' to ID: '${resolvedId}'`);
            return resolvedId;
        }
    }
    
    // If direct lookup fails, try searching operational points
    if (window.railMLData && window.railMLData.operationalPoints) {
        const operationalPoints = window.railMLData.operationalPoints;
        for (const opPoint of operationalPoints) {
            // Check if bipRef matches any operational point ID or reference
            if (opPoint.id === bipRef || opPoint.ref === bipRef) {
                console.log(`Found operational point match for bipRef '${bipRef}': ID '${opPoint.id}'`);
                return opPoint.id;
            }
        }
    }
    
    console.log(`Could not resolve bipRef: '${bipRef}'`);
    return null;
}


/**
 * Convert time from total seconds back to HH:MM:SS
 * @param {number} totalSeconds - Time in total seconds (e.g., 13080 for "03:38:00")
 * @returns {string} - Time in HH:MM:SS format (e.g., "03:38:00")
 */
function secondsToTime(totalSeconds) {
    const HH = Math.floor(totalSeconds / 3600);
    const MM = Math.floor((totalSeconds % 3600) / 60);
    const SS = totalSeconds % 60;

    return `${String(HH).padStart(2, '0')}:${String(MM).padStart(2, '0')}:${String(SS).padStart(2, '0')}`;
}

/**
 * Convert time from HH:MM:SS format to HHMM plus tenths of a minute
 * @param {string} timeString - Time in HH:MM:SS format (e.g., "03:38:00")
 * @returns {Object} - Object with formattedTime and seconds remainder, or null if invalid
 */
function convertTimeFormat(timeString) {
    if (!timeString || typeof timeString !== 'string') {
        return null;
    }

    // Match HH:MM:SS format
    const timeMatch = timeString.match(/^(\d{2}):(\d{2}):(\d{2})$/);
    if (!timeMatch) {
        console.warn(`Invalid time format: ${timeString}. Expected HH:MM:SS format.`);
        return null;
    }

    let hours = Number(timeMatch[1]);
    let minutes = Number(timeMatch[2]);
    const seconds = Number(timeMatch[3]);
    const remainder = seconds % 6;
    let tenthsOfMinute = Math.round(seconds / 6);

    if (tenthsOfMinute === 10) {
        tenthsOfMinute = 0;
        minutes += 1;
    }
    if (minutes === 60) {
        minutes = 0;
        hours += 1;
    }

    const formattedTime = `${String(hours).padStart(2, '0')}${String(minutes).padStart(2, '0')}${tenthsOfMinute}`;
    return {
        formattedTime: formattedTime,
        remainder: remainder
    };
}

function incrementFormattedTimeByOneTenth(formattedTime) {
    if (!/^\d{5}$/.test(formattedTime)) {
        return formattedTime;
    }

    let hours = Number(formattedTime.slice(0, 2));
    let minutes = Number(formattedTime.slice(2, 4));
    let tenths = Number(formattedTime[4]) + 1;
    if (tenths === 10) {
        tenths = 0;
        minutes += 1;
    }
    if (minutes === 60) {
        minutes = 0;
        hours += 1;
    }
    return `${String(hours).padStart(2, '0')}${String(minutes).padStart(2, '0')}${tenths}`;
}

/**
 * Get track name from tracks based on track ID (ownsTrackRef)
 * @param {string} trackId - The track ID to search for
 * @returns {string|null} - The track name or null if not found
 */
function getTrackNameById(trackId) {
    if (!window.railMLData || !window.railMLData.functionalInfrastructure) {
        console.warn('window.railMLData.functionalInfrastructure is not available');
        return null;
    }

    const functionalInfrastructure = window.railMLData.functionalInfrastructure;
    if (!Array.isArray(functionalInfrastructure) || functionalInfrastructure.length === 0) {
        console.warn('window.railMLData.functionalInfrastructure is not a valid array');
        return null;
    }

    // Access functionalInfrastructure[0].tracks[0].track
    const infraElement = functionalInfrastructure[0];
    if (!infraElement.tracks || !Array.isArray(infraElement.tracks) || infraElement.tracks.length === 0) {
        console.warn('tracks is not available in functionalInfrastructure');
        return null;
    }

    const tracksElement = infraElement.tracks[0];
    if (!tracksElement.track || !Array.isArray(tracksElement.track)) {
        console.warn('track array is not available in tracks');
        return null;
    }

    // Search for the track with matching ID
    const tracks = tracksElement.track;
    for (const track of tracks) {
        if (track.id === trackId) {
            // Found matching track, now get track name
            if (track.name && Array.isArray(track.name) && track.name.length > 0) {
                const nameElement = track.name[0];
                if (nameElement.name) {
                    return nameElement.name;
                }
            }
            // Track found but no name available
            console.warn(`Track with ID '${trackId}' found but no name available`);
            return null;
        }
    }

    // Track ID not found
    console.warn(`Track with ID '${trackId}' not found`);
    return null;
}

/**
 * Get track name description from tracks based on track ID.
 * @param {string} trackId - The track ID to search for
 * @returns {string|null} - The track name description or null if not found
 */
function getTrackDescriptionById(trackId) {
    if (!window.railMLData || !window.railMLData.functionalInfrastructure) {
        console.warn('window.railMLData.functionalInfrastructure is not available');
        return null;
    }

    const functionalInfrastructure = window.railMLData.functionalInfrastructure;
    if (!Array.isArray(functionalInfrastructure) || functionalInfrastructure.length === 0) {
        console.warn('window.railMLData.functionalInfrastructure is not a valid array');
        return null;
    }

    const infraElement = functionalInfrastructure[0];
    if (!infraElement.tracks || !Array.isArray(infraElement.tracks) || infraElement.tracks.length === 0) {
        console.warn('tracks is not available in functionalInfrastructure');
        return null;
    }

    const tracksElement = infraElement.tracks[0];
    if (!tracksElement.track || !Array.isArray(tracksElement.track)) {
        console.warn('track array is not available in tracks');
        return null;
    }

    const tracks = tracksElement.track;
    for (const track of tracks) {
        if (track.id === trackId) {
            if (track.name && Array.isArray(track.name) && track.name.length > 0) {
                const nameElement = track.name[0];

                if (nameElement && typeof nameElement.description === 'string' && nameElement.description.trim() !== '') {
                    return nameElement.description;
                }

                // Fallback when description is absent but name is present.
                if (nameElement && typeof nameElement.name === 'string' && nameElement.name.trim() !== '') {
                    return nameElement.name;
                }
            }

            console.warn(`Track with ID '${trackId}' found but no name description available`);
            return null;
        }
    }

    console.warn(`Track with ID '${trackId}' not found`);
    return null;
}

/**
 * Get base itinerary ref from itinerary data based on itinerary reference
 * @param {string} itineraryRef - The itinerary reference to search for
 * @returns {string|null} - The base itinerary reference or null if not found
 */
function getBaseItineraryRef(itineraryRef) {
    if (!window.railMLData || !window.railMLData.itinerary) {
        console.warn('window.railMLData.itinerary is not available');
        return null;
    }

    const itineraries = window.railMLData.itinerary;
    if (!Array.isArray(itineraries)) {
        console.warn('window.railMLData.itinerary is not an array');
        return null;
    }

    for (const itinerary of itineraries) {
        if (itinerary.id === itineraryRef) {
            // Found matching itinerary, now get base itinerary ref from range
            if (itinerary.range && itinerary.range.baseItineraryRef) {
                return itinerary.range.baseItineraryRef;
            } else if (itinerary.range && Array.isArray(itinerary.range)) {
                // Handle case where range is an array
                for (const range of itinerary.range) {
                    if (range.baseItineraryRef) {
                        return range.baseItineraryRef;
                    }
                }
            }
            // Itinerary found but no base itinerary ref
            console.warn(`Itinerary with ID '${itineraryRef}' found but no baseItineraryRef available`);
            return null;
        }
    }

    // Itinerary ID not found
    console.warn(`Itinerary with ID '${itineraryRef}' not found`);
    return null;
}

/**
 * Get base itinerary points data from baseItinerary based on baseItineraryRef
 * @param {string} baseItineraryRef - The base itinerary reference to search for
 * @returns {Array|null} - Array of objects containing baseItineraryPoint data or null if not found
 */
function getBaseItineraryPoints(baseItineraryRef) {
    if (!window.railMLData || !window.railMLData.baseItinerary) {
        console.warn('window.railMLData.baseItinerary is not available');
        return null;
    }

    const baseItineraries = window.railMLData.baseItinerary;
    if (!Array.isArray(baseItineraries)) {
        console.warn('window.railMLData.baseItinerary is not an array');
        return null;
    }

    for (const baseItinerary of baseItineraries) {
        if (baseItinerary.id === baseItineraryRef) {
            if (Array.isArray(baseItinerary.dldPoints)) {
                const compactPoints = baseItinerary.dldPoints;
                const itineraryPoints = [];
                for (let pointOffset = 0; pointOffset < compactPoints.length; pointOffset += 9) {
                    itineraryPoints.push({
                        index: pointOffset / 9,
                        id: compactPoints[pointOffset],
                        routingCode: compactPoints[pointOffset + 1],
                        locationRef: compactPoints[pointOffset + 2],
                        arrivalTime: compactPoints[pointOffset + 3],
                        departureTime: compactPoints[pointOffset + 4],
                        elementType: compactPoints[pointOffset + 5],
                        trackRef: compactPoints[pointOffset + 6],
                        stopType: compactPoints[pointOffset + 7],
                        travelledDistance: compactPoints[pointOffset + 8]
                    });
                }
                return itineraryPoints;
            }

            // Found matching base itinerary, now extract baseItineraryPoint data
            if (!baseItinerary.baseItineraryPoint || !Array.isArray(baseItinerary.baseItineraryPoint)) {
                console.warn(`Base itinerary with ID '${baseItineraryRef}' found but no baseItineraryPoint array available`);
                return [];
            }

            const itineraryPoints = [];
            
            baseItinerary.baseItineraryPoint.forEach((point, index) => {
                const pointData = {
                    index: index,
                    id: point.id || null,
                    routingCode: point.routingCode || null,
                    locationRef: point.locationRef || null,
                    arrivalTime: null,
                    departureTime: null,
                    elementType: null,
                    trackRef: null,
                    stopType: null,
                    travelledDistance: null
                };

                // Extract arrival time from times[0].arrival[0].time
                if (point.times && Array.isArray(point.times) && point.times.length > 0) {
                    const timeEntry = point.times[0];
                    if (timeEntry.arrival && Array.isArray(timeEntry.arrival) && timeEntry.arrival.length > 0) {
                        pointData.arrivalTime = timeEntry.arrival[0].time;
                    }
                    if (timeEntry.departure && Array.isArray(timeEntry.departure) && timeEntry.departure.length > 0) {
                        pointData.departureTime = timeEntry.departure[0].time;
                    }
                }

                // Extract elementType from stop[0] or pass[0]
                if (point.stop && Array.isArray(point.stop) && point.stop.length > 0) {
                    pointData.elementType = point.stop[0].elementType;
                    
                    // Extract stop type from isCommercial or isOperationalRU
                    const stopElement = point.stop[0];
                    if (stopElement.isCommercial && Array.isArray(stopElement.isCommercial) && stopElement.isCommercial.length > 0) {
                        pointData.stopType = stopElement.isCommercial[0].elementType;
                    } else if (stopElement.isOperationalRU && Array.isArray(stopElement.isOperationalRU) && stopElement.isOperationalRU.length > 0) {
                        pointData.stopType = stopElement.isOperationalRU[0].elementType;
                    }
                } else if (point.pass && Array.isArray(point.pass) && point.pass.length > 0) {
                    pointData.elementType = point.pass[0].elementType;
                }

                // Extract trackRef from trackRef[0].ref
                if (point.trackRef && Array.isArray(point.trackRef) && point.trackRef.length > 0) {
                    const trackRefElement = point.trackRef[0];
                    if (trackRefElement.ref) {
                        pointData.trackRef = trackRefElement.ref;
                    }
                }

                // Extract travelledDistance from followupSections.followupSection
                if (point.followupSections && Array.isArray(point.followupSections) && point.followupSections.length > 0) {
                    const followupSectionsNode = point.followupSections[0];
                    if (followupSectionsNode.followupSection && Array.isArray(followupSectionsNode.followupSection)) {
                        let pointTravelledDistance = 0;
                        let hasPointTravelledDistance = false;

                        followupSectionsNode.followupSection.forEach((followupSection) => {
                            const rawTravelledDistance = followupSection ? followupSection.travelledDistance : null;
                            const numericTravelledDistance = Number.parseFloat(rawTravelledDistance);
                            if (Number.isFinite(numericTravelledDistance)) {
                                pointTravelledDistance += numericTravelledDistance;
                                hasPointTravelledDistance = true;
                            }
                        });

                        if (hasPointTravelledDistance) {
                            pointData.travelledDistance = pointTravelledDistance;
                        }
                    }
                }

                itineraryPoints.push(pointData);
            });

            return itineraryPoints;
        }
    }

    // Base itinerary ID not found
    console.warn(`Base itinerary with ID '${baseItineraryRef}' not found`);
    return null;
}

function getSelectedTimetableDescription() {
    const conversionDescription = window.railMLConversionContext?.selectedTimetableDescription;
    if (conversionDescription) {
        return conversionDescription;
    }

    const timetableSelect = document.getElementById('timetableSelect');
    if (!timetableSelect || timetableSelect.selectedIndex < 0) {
        return null;
    }

    const selectedOption = timetableSelect.options[timetableSelect.selectedIndex];
    if (!selectedOption) {
        return null;
    }

    const timetableId = selectedOption.getAttribute('data-timetable-id');
    if (timetableId && timetableId.trim().length > 0) {
        return timetableId.trim();
    }

    const optionText = (selectedOption.textContent || '').trim();
    return optionText || null;
}

function getTripTypeCode() {
    const context = window.railMLConversionContext || {};
    const filePath = context.selectedFilePath || '';
    const fileName = context.selectedFileMetadata?.fileName || filePath.split(/[\\\/]/).pop() || '';
    const timetableDescription = String(context.selectedTimetableDescription || '').toUpperCase();
    const timetableType = String(context.selectedTimetableType || '').toUpperCase();

    if (fileName.toUpperCase().startsWith('TP')) {
        return 'D';
    }

    if (timetableDescription.includes('SWTT') || timetableType === 'SWTT') {
        return 'S';
    }

    return 'U';
}

function getUniqueFileCode() {
    // Example: "TP WK20 2025 12 (30 02) WD 5.11 COMBINED"
    const context = window.railMLConversionContext || {};
    const filePath = context.selectedFilePath || '';
    const fileName = context.selectedFileMetadata?.fileName || filePath.split(/[\\\/]/).pop() || '';

    if (/^(?:TS|OT)/i.test(fileName)) {
        const timetableMatch = fileName.match(/\bSWTT([PFC])\b/i);
        const versionMatch = fileName.match(/V(\d{1,2})\.(\d{2})(?!\d)/i);
        if (!versionMatch) {
            throw new Error(`Missing version in TS/OT file name "${fileName}". Expected a version like V07.00.`);
        }

        if (!timetableMatch) {
            return null;
        }

        const version = `${Number(versionMatch[1])}${versionMatch[2]}`.padStart(3, '0');
        if (version.length !== 3) {
            return null;
        }

        const prefix = /^OT/i.test(fileName) ? 'O' : 'S';
        return `${prefix}${timetableMatch[1].toUpperCase()}${version}`;
    }

    const match = fileName.match(/\b(20\d{2})\s+(0[1-9]|1[0-2])\b.*\bW([DE])\b/i);

    if (!match) {
        return null;
    }

    const year = match[1].slice(-2); // 2025 -> 25
    const month = match[2]; // 12 -> 12
    const dayType = match[3].toUpperCase(); // WD -> D, WE -> E

    return `${dayType}${month}${year}`;
}

function getOperationDate() {
    const context = window.railMLConversionContext || {};
    const filePath = context.selectedFilePath || '';
    const fileName = context.selectedFileMetadata?.fileName || filePath.split(/[\\\/]/).pop() || '';

    if (/^(?:TS|OT|PP)/i.test(fileName)) {
        return getNetworkDateFromProjects();
    }

    const startDate = context.selectedFileMetadata?.startDate;

    if (!(startDate instanceof Date) || Number.isNaN(startDate.getTime())) {
        return '';
    }

    const year = startDate.getFullYear();
    const month = String(startDate.getMonth() + 1).padStart(2, '0');
    const day = String(startDate.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
}

function getNetworkDateFromProjects() {
    const projects = window.railMLData?.projects;
    if (!Array.isArray(projects)) {
        return '';
    }

    for (const projectsNode of projects) {
        if (!projectsNode || !Array.isArray(projectsNode.project)) {
            continue;
        }

        for (const project of projectsNode.project) {
            if (!project || !Array.isArray(project.phase)) {
                continue;
            }

            for (const phase of project.phase) {
                const rawStartDate = phase?.startDate || phase?.startdate;
                if (typeof rawStartDate === 'string' && rawStartDate.trim().length > 0) {
                    const normalizedStartDate = formatDateToYYYYMMDD(rawStartDate.trim());
                    if (normalizedStartDate) {
                        return normalizedStartDate;
                    }
                }
            }
        }
    }

    return '';
}

function formatDateToYYYYMMDD(dateValue) {
    if (typeof dateValue !== 'string') {
        return '';
    }

    const trimmedValue = dateValue.trim();
    const digitsOnly = trimmedValue.replace(/\D/g, '');

    // Already in yyyymmdd format.
    if (/^\d{8}$/.test(trimmedValue)) {
        return trimmedValue;
    }

    // Supports common separators like yyyy-mm-dd, yyyy/mm/dd, dd-mm-yyyy.
    if (/^\d{8}$/.test(digitsOnly)) {
        if (/^\d{4}/.test(trimmedValue)) {
            return digitsOnly;
        }
        return `${digitsOnly.slice(4, 8)}${digitsOnly.slice(2, 4)}${digitsOnly.slice(0, 2)}`;
    }

    const parsedDate = new Date(trimmedValue);
    if (Number.isNaN(parsedDate.getTime())) {
        return '';
    }

    const year = parsedDate.getFullYear();
    const month = String(parsedDate.getMonth() + 1).padStart(2, '0');
    const day = String(parsedDate.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
}

/**
 * Get operational connection references based on variant ID
 * @param {string} variantId - The variant ID to search for
 * @returns {Array} - Array of operational connections with matching connector/feeder references
 */
function getOperationalConnectionsByVariantIdConnector(variantId) {
    if (!window.railMLData || !window.railMLData.operationalConnection) {
        console.warn('window.railMLData.operationalConnection is not available');
        return [];
    }

    const operationalConnections = window.railMLData.operationalConnection;
    const matchingConnections = [];

    operationalConnections.forEach((connection, connectionIndex) => {
        const connectionMatch = {
            connectionIndex: connectionIndex,
            connectionData: connection,
            connectorMatches: [],
            feederMatches: []
        };

        let hasMatch = false;

        // Check connector references
        if (connection.connector && Array.isArray(connection.connector)) {
            connection.connector.forEach((connector, connectorIndex) => {
                if (connector.operationalTrainReference && Array.isArray(connector.operationalTrainReference)) {
                    connector.operationalTrainReference.forEach((trainRef, refIndex) => {
                        if (trainRef.trainVariantRef === variantId) {
                            connectionMatch.connectorMatches.push({
                                connectorIndex: connectorIndex,
                                refIndex: refIndex,
                                trainVariantRef: trainRef.trainVariantRef,
                                bipRef: trainRef.bipRef,
                                trainValidityRef: trainRef.trainValidityRef,
                                type: trainRef['xsi:type']
                            });
                            hasMatch = true;
                        }
                    });
                }
            });
        }

        // Only add connection if it has matches
        if (hasMatch) {
            matchingConnections.push(connectionMatch);
        }
    });

    return matchingConnections;
}

/**
 * Get operational connections based on variant ID matching to feeder train variant references only
 * @param {string} variantId - The variant ID to search for in feeder references
 * @returns {Array} - Array of operational connections with matching feeder references
 */
function getOperationalConnectionsByVariantIdFeeder(variantId) {
    if (!window.railMLData || !window.railMLData.operationalConnection) {
        console.warn('window.railMLData.operationalConnection is not available');
        return [];
    }

    const operationalConnections = window.railMLData.operationalConnection;
    const matchingConnections = [];

    operationalConnections.forEach((connection, connectionIndex) => {
        const connectionMatch = {
            connectionIndex: connectionIndex,
            connectionData: connection,
            feederMatches: []
        };

        let hasFeederMatch = false;

        // Check only feeder references
        if (connection.feeder && Array.isArray(connection.feeder)) {
            connection.feeder.forEach((feeder, feederIndex) => {
                if (feeder.operationalTrainReference && Array.isArray(feeder.operationalTrainReference)) {
                    feeder.operationalTrainReference.forEach((trainRef, refIndex) => {
                        if (trainRef.trainVariantRef === variantId) {
                            connectionMatch.feederMatches.push({
                                feederIndex: feederIndex,
                                refIndex: refIndex,
                                trainVariantRef: trainRef.trainVariantRef,
                                bipRef: trainRef.bipRef,
                                trainValidityRef: trainRef.trainValidityRef,
                                type: trainRef['xsi:type']
                            });
                            hasFeederMatch = true;
                        }
                    });
                }
            });
        }

        // Only add connection if it has feeder matches
        if (hasFeederMatch) {
            matchingConnections.push(connectionMatch);
        }
    });

    return matchingConnections;
}

/**
 * Get all operational train variant references from operational connections
 * @returns {Object} - Object with connector and feeder references grouped by variant ID
 */
function getAllOperationalConnectionReferences() {
    if (!window.railMLData || !window.railMLData.operationalConnection) {
        console.warn('window.railMLData.operationalConnection is not available');
        return { connectorRefs: {}, feederRefs: {} };
    }

    const operationalConnections = window.railMLData.operationalConnection;
    const connectorRefs = {};
    const feederRefs = {};

    operationalConnections.forEach((connection, connectionIndex) => {
        // Process connector references
        if (connection.connector && Array.isArray(connection.connector)) {
            connection.connector.forEach((connector) => {
                if (connector.operationalTrainReference && Array.isArray(connector.operationalTrainReference)) {
                    connector.operationalTrainReference.forEach((trainRef) => {
                        const variantRef = trainRef.trainVariantRef;
                        if (variantRef) {
                            if (!connectorRefs[variantRef]) {
                                connectorRefs[variantRef] = [];
                            }
                            connectorRefs[variantRef].push({
                                connectionIndex: connectionIndex,
                                bipRef: trainRef.bipRef,
                                trainValidityRef: trainRef.trainValidityRef,
                                type: trainRef['xsi:type'],
                                minimalTransferTime: connection.minimalTransferTime
                            });
                        }
                    });
                }
            });
        }

        // Process feeder references
        if (connection.feeder && Array.isArray(connection.feeder)) {
            connection.feeder.forEach((feeder) => {
                if (feeder.operationalTrainReference && Array.isArray(feeder.operationalTrainReference)) {
                    feeder.operationalTrainReference.forEach((trainRef) => {
                        const variantRef = trainRef.trainVariantRef;
                        if (variantRef) {
                            if (!feederRefs[variantRef]) {
                                feederRefs[variantRef] = [];
                            }
                            feederRefs[variantRef].push({
                                connectionIndex: connectionIndex,
                                bipRef: trainRef.bipRef,
                                trainValidityRef: trainRef.trainValidityRef,
                                type: trainRef['xsi:type'],
                                minimalTransferTime: connection.minimalTransferTime
                            });
                        }
                    });
                }
            });
        }
    });

    return { connectorRefs, feederRefs };
}

/**
 * Get formation.formationRef, variant.validityRef, and identifier.operationalTrainNumber as an array based on OperationalTrainVariant.id
 * @param {string} variantId - The OperationalTrainVariant.id to search for
 * @returns {Array} - Array containing [formationRefs, validityRef, operationalTrainNumber] or null if variant not found
 */
function getFormationAndValidityRefsByVariantId(variantId) {
    if (variantId === null || variantId === undefined || variantId === '') {
        return null;
    }

    if (!window.railMLData || !window.railMLData.operationalTrain) {
        console.warn('window.railMLData.operationalTrain is not available');
        return null;
    }

    const operationalTrains = window.railMLData.operationalTrain;

    for (const train of operationalTrains) {
        const operationalTrainVariants = train.operationalTrainVariant || [];
        
        for (const variant of operationalTrainVariants) {
            if (variant.id === variantId) {
                const result = {
                    formationRefs: [],
                    validityRef: variant.validityRef || null,
                    operationalTrainNumber: null
                };

                // Extract formation references from operationalTrainSection
                if (variant.operationalTrainSection && Array.isArray(variant.operationalTrainSection)) {
                    variant.operationalTrainSection.forEach(section => {
                        // Check operationalTrainSectionPart for formation information
                        if (section.operationalTrainSectionPart && Array.isArray(section.operationalTrainSectionPart)) {
                            section.operationalTrainSectionPart.forEach(part => {
                                if (part.formationInformation && Array.isArray(part.formationInformation)) {
                                    part.formationInformation.forEach(formation => {
                                        if (formation.formationRef) {
                                            result.formationRefs.push(formation.formationRef);
                                        }
                                    });
                                }
                            });
                        }
                    });
                }

                // Extract operational train number from identifiers
                if (variant.identifiers && Array.isArray(variant.identifiers)) {
                    variant.identifiers.forEach(identifierGroup => {
                        if (identifierGroup.identifier && Array.isArray(identifierGroup.identifier)) {
                            identifierGroup.identifier.forEach(identifier => {
                                if (identifier.type === 'OperationalTrainNumber') {
                                    result.operationalTrainNumber = identifier.number || null;
                                }
                            });
                        }
                    });
                }

                // Return as array: [formationRefs, validityRef, operationalTrainNumber]
                return [result.formationRefs, result.validityRef, result.operationalTrainNumber];
            }
        }
    }

    console.warn(`OperationalTrainVariant with ID '${variantId}' not found`);
    return null;
}



// Initialize the converter when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    new RailMLToDatasetConverter();

    // Initialize default DLD output path to Downloads folder
    if (window.electronAPI.getDownloadsPath) {
        window.electronAPI.getDownloadsPath().then((downloadsPath) => {
            const sep = downloadsPath.includes('\\') ? '\\' : '/';
            const defaultPath = downloadsPath + sep + 'identifiers.dld';
            const outputPathInput = document.getElementById('dldOutputPath');
            if (outputPathInput) {
                outputPathInput.value = defaultPath;
            }
            window.dldOutputPath = defaultPath;
        }).catch(() => {});
    }

    const browseDldPathBtn = document.getElementById('browseDldPathBtn');
    if (browseDldPathBtn) {
        browseDldPathBtn.addEventListener('click', async () => {
            const result = await window.electronAPI.saveDldFile();
            if (!result.canceled && result.filePath) {
                const outputPathInput = document.getElementById('dldOutputPath');
                if (outputPathInput) {
                    outputPathInput.value = result.filePath;
                }
                window.dldOutputPath = result.filePath;
            }
        });
    }
});