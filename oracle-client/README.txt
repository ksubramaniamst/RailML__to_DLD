Place the full Oracle Instant Client x64 contents in this folder before building.

Do not copy only oci.dll.
The packaged app needs the matching set of Oracle client files from Instant Client Basic or Basic Light.

Typical contents include:
- oci.dll
- oraociei19.dll or similar
- other DLLs shipped with the same x64 Instant Client package

How it works:
1. Set ORACLE_USE_THICK=true in .env.
2. Leave ORACLE_CLIENT_LIB_DIR unset if you want to use this bundled folder.
3. Build the app.
4. The packaged app will load resources/oracle-client automatically when oci.dll is present.

Important:
- Use x64 Instant Client to match the x64 Electron build.
- Keep all files from the same Instant Client version together.