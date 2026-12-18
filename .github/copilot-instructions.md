# RailML to CSV Converter - Copilot Instructions

This is an Electron.js application that converts RailML files to CSV format with all elements included.

## Project Structure
- `main.js` - Main Electron process handling file operations and window management
- `preload.js` - Security bridge between main and renderer processes
- `index.html` - Application UI layout
- `styles.css` - Application styling with modern design
- `renderer.js` - UI logic and RailML to CSV conversion functionality
- `package.json` - Project configuration and dependencies

## Key Features
- File selection dialog for RailML/XML files
- Configurable conversion options (attributes, hierarchy, text content)
- Real-time progress tracking
- CSV export with proper escaping
- Modern, responsive UI design

## Usage
- Run with: `npm start` or use the VS Code task "Start Electron App"
- Development mode: `npm run dev`

## Technology Stack
- Electron for cross-platform desktop app
- Vanilla JavaScript with DOM Parser API for XML processing
- CSS3 for modern styling
- Secure IPC communication patterns