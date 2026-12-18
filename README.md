# RailML to CSV Converter

An Electron application that converts RailML files to CSV format, extracting all elements with their attributes, hierarchy, and content.

## Features

- **File Selection**: Easy file picker for RailML/XML files
- **XSD Schema Support**: Optional XSD schema loading for enhanced element definitions
- **Hierarchical Mapping**: Transform element names and values using CSV mapping files
- **Conversion Options**:
  - Include element attributes
  - Include element hierarchy and parent relationships
  - Include text content from elements
- **Advanced Mapping**: Support for nested elements like `Validity.weekpattern.startdate`
- **Value Transformation**: Built-in formatters for dates, times, and text formatting
- **Progress Tracking**: Real-time conversion progress with status updates
- **Multiple Export Formats**: CSV, Excel (XLSX), and JSON export options
- **User-Friendly Interface**: Clean, modern UI with responsive design

## New: Hierarchical Mapping Support

Transform deeply nested RailML elements using mapping configuration files:

- **Path-based mapping**: `Validity.bitmaskvalidity.weekpatterns.weekpattern.startdate`
- **Wildcard patterns**: `*/operationalTrain.trainNumber`
- **Value transformation**: Convert codes to readable names
- **Custom formatting**: Apply date/time formatting and text transformations

See [MAPPING_GUIDE.md](MAPPING_GUIDE.md) for detailed documentation.

## Installation

1. Clone or download this repository
2. Install dependencies:
   ```bash
   npm install
   ```

## Usage

### Development Mode
```bash
npm run dev
```

### Production Mode
```bash
npm start
```

### Portable EXE (No Admin Install)
Build a portable Windows executable that users can run without an installer:

```bash
npm run dist:portable
```

Output will be generated under `dist/` as a portable `.exe`.

Notes for restricted user devices:
- No admin installation is required.
- Users can run the app from a writable folder (for example `%USERPROFILE%\\Downloads` or `%USERPROFILE%\\Desktop`).
- If Oracle Thick mode is needed, you can bundle Oracle Instant Client x64 with the app by placing the client files under `oracle-client/` before building. The packaged app will look for `resources/oracle-client/oci.dll` automatically.
- `ORACLE_CLIENT_LIB_DIR` is still supported as an override when you want to point to an external client folder instead of bundling it.
- For packaged EXE runs, place `.env` next to the EXE so Oracle credentials are available at runtime.
- `ORACLE_USE_THICK` can be omitted when bundling `oracle-client/`; the app will auto-enable Thick mode if `oci.dll` is detected.

## How It Works

1. **Select RailML File**: Click "Select RailML File" to choose your RailML or XML file
2. **Choose Options**: Configure what data to include in the CSV:
   - **Include element attributes**: Adds all XML attributes as columns
   - **Include element hierarchy**: Adds parent element and full hierarchy path
   - **Include text content**: Includes the text content of elements
3. **Convert**: Click "Convert to CSV" to process the file
4. **Save**: Choose where to save the resulting CSV file

## CSV Output Format

The generated CSV will include:

- **Element Name**: The XML tag name
- **Parent Element**: The immediate parent element (if hierarchy option is enabled)
- **Hierarchy Path**: Full path from root to element (if hierarchy option is enabled)
- **Text Content**: Direct text content of the element (if content option is enabled)
- **@attribute_name**: One column for each attribute (if attributes option is enabled)

## File Structure

```
├── main.js           # Main Electron process
├── preload.js        # Secure bridge between main and renderer
├── index.html        # Application UI
├── styles.css        # Application styling
├── renderer.js       # UI logic and conversion functionality
├── package.json      # Project configuration
└── README.md         # This file
```

## Development

The application is built with:
- **Electron**: Cross-platform desktop app framework
- **Vanilla JavaScript**: No additional frontend frameworks
- **CSS3**: Modern styling with gradients and animations
- **DOM Parser API**: Built-in XML parsing

## Security

- Context isolation enabled
- Node integration disabled in renderer
- Secure IPC communication via preload script

## License

ISC