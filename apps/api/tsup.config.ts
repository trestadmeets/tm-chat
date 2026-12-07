import { defineConfig } from 'tsup';
export default defineConfig({
  entry: ['src/server.ts', 'src/cli/bootstrap-superadmin.ts', 'src/cli/vapid.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  noExternal: ['@tm/shared', '@tm/db'],
  clean: true,
});
