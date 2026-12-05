# Relatório de revisão: célula EXT46 (`resources/**`, `fs/**`, `process/**`, `migrations/**`)

- **Célula**: `EXT46` (prefixo `U02-EXT46`)
- **Estado**: concluída pelo orquestrador em 2026-12-05 por varredura dirigida das fontes de `src/fs` e `src/process` (2.192 linhas); `resources/**` e `migrations/**` desta célula são diretórios de teste e não foram lidos

## Achados

Nenhum achado novo.

## Superfícies verificadas

- `fs/zip.ts`: só cria arquivos (`writeZipArchive`), não extrai; não há caminho de zip slip.
- `fs/output-files.ts`: diretório por UID em `<tmpdir>/nycode-out-<uid>`, `ensureOutputDirSync` recusa symlink, diretório de outro dono e corrige o modo para `0o700`; os dois caminhos de escrita (`writeOutputFile`, `createOutputFileStream`) passam por ele e abrem com `wx`.
- `fs/atomic-write.ts`: temp no mesmo diretório, `fsync` e `rename`; segue symlink de propósito (dotfiles) e falha fechado em `ELOOP`.
- `process/shell.ts`: `isSignalablePid` impede `kill(0)` e `kill(-0)` (que atingiriam o grupo do próprio Nycode) antes de todo sinal ao grupo.

## O que não foi feito e por quê

- Leitura integral de `fs/safe-file-io.ts`, `fs/paths.ts`, `fs/mime.ts`, `process/cgroup-memory.ts`, `process/child-process.ts` e dos testes da célula.
- Nada rodado: sem mudança de código.
