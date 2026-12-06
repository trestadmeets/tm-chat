import type { FastifyInstance } from 'fastify';
import usersRoutes from './users';
import miscRoutes from './misc';

export default async function adminRoutes(app: FastifyInstance) {
  await app.register(usersRoutes, { prefix: '/users' });
  await app.register(miscRoutes);
}
