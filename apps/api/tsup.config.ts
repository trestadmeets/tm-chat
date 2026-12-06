import { defineConfig } from 'tsup';
export default defineConfig({
  entry: ['src/server.ts', 'src/cli/bootstrap-superadmin.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  noExternal: ['@tm/shared', '@tm/db'],
  clean: true,
});
