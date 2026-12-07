import type { FastifyInstance } from 'fastify';
import usersRoutes from './users';
import miscRoutes from './misc';
import channelAdminRoutes from './channels';

export default async function adminRoutes(app: FastifyInstance) {
  await app.register(usersRoutes, { prefix: '/users' });
  await app.register(miscRoutes);
  await app.register(channelAdminRoutes);
}
