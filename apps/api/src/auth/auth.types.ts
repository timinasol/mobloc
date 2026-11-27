export type Role = 'admin' | 'supervisor' | 'agent';

export interface JwtPayload { sub: string; role: Role }

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  departmentIds: string[];
}
