/**
 * Authentication Module with PostgreSQL
 * Priority: PostgreSQL → Wix → Test Users
 */

import { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { queryOne, queryMany } from './postgres'
import { elegirCuentaLogin } from './elegir-cuenta-login'
import { isContractExpired } from './contract-expiry'

interface CuentaUsuario {
  _id: string
  email: string
  password: string
  nombre: string
  rol: string
  activo: boolean
  userLogin?: string | null
  numberid?: string | null
}

/** finalContrato del registro PROPIO de la cuenta (no el de un hermano). */
async function contratoVencido(identificador: string, user: CuentaUsuario): Promise<boolean> {
  // Los hermanos comparten el email del apoderado: se acota por `userLogin` /
  // `numeroId` (= numberid). Staff/titulares (sin ninguno) caen al email.
  const uLogin = (user.userLogin || '').trim();
  const uNum = (user.numberid || '').trim();
  const peopleRecord = await queryOne<{ finalContrato: string | null }>(
    `SELECT "finalContrato" FROM "PEOPLE"
     WHERE (
       ($2 <> '' AND "userLogin" = $2)
       OR ($3 <> '' AND REPLACE(REPLACE(REPLACE("numeroId",'.',''),'-',''),' ','') = REPLACE(REPLACE(REPLACE($3,'.',''),'-',''),' ',''))
       OR ($2 = '' AND $3 = '' AND LOWER("email") = LOWER($1))
     ) AND "finalContrato" IS NOT NULL
     ORDER BY "finalContrato" DESC LIMIT 1`,
    [user.email || identificador, uLogin, uNum]
  );
  return isContractExpired(peopleRecord?.finalContrato);
}

/** Acepta bcrypt y texto plano (legacy). */
async function claveCoincide(clave: string, guardada: string | null): Promise<boolean> {
  if (!guardada) return false;
  if (/^\$2[aby]\$/.test(guardada)) return bcrypt.compare(clave, guardada);
  return clave === guardada;
}

/**
 * Verify user credentials against PostgreSQL.
 * Throws 'BLOCKED' if user is inactive (admin disabled).
 * Throws 'EXPIRED' if user is inactive due to expired contract.
 * Returns null for wrong password or user not found.
 */
async function verifyUserPostgres(email: string, password: string) {
  try {
    console.log('🔍 [PostgreSQL] Buscando usuario:', email);

    // El identificador puede ser el email (titulares/staff) o el userLogin
    // (estudiantes MOSAICO). Un correo puede tener VARIAS cuentas (hermanos,
    // contrato anterior): se traen todas y decide `elegirCuentaLogin`.
    const usuarios = await queryMany<CuentaUsuario>(
      `SELECT "_id", "email", "password", "nombre", "rol", "activo", "userLogin", "numberid"
       FROM "USUARIOS_ROLES"
       WHERE "email" = $1 OR "userLogin" = $1
       ORDER BY ("userLogin" = $1) DESC NULLS LAST, "activo" DESC NULLS LAST,
                "_createdDate" DESC NULLS LAST, "_id"`,
      [email]
    );

    const candidatas = [];
    for (const u of usuarios) {
      candidatas.push({
        usuario: u,
        rol: u.rol,
        activo: !!u.activo,
        claveOk: await claveCoincide(password, u.password),
        vencido: await contratoVencido(email, u),
      });
    }

    const eleccion = elegirCuentaLogin(candidatas);
    if (eleccion.tipo === 'BLOCKED' || eleccion.tipo === 'EXPIRED') {
      console.log('⚠️ [PostgreSQL] Acceso denegado:', eleccion.tipo);
      throw new Error(eleccion.tipo);
    }
    if (eleccion.tipo === 'INVALIDA') {
      console.log('❌ [PostgreSQL] Usuario o contraseña incorrectos');
      return null;
    }

    const user = eleccion.cuenta.usuario;
    console.log('✅ [PostgreSQL] Login exitoso:', { email: user.email, rol: user.rol });
    return {
      id: user._id,
      email: user.email,
      name: user.nombre,
      role: user.rol,
    };
  } catch (error) {
    // Re-throw our custom errors so authorize() can propagate them to the client
    if (error instanceof Error && (error.message === 'BLOCKED' || error.message === 'EXPIRED')) {
      throw error;
    }
    console.error('❌ [PostgreSQL] Error:', error instanceof Error ? error.message : String(error));
    return null;
  }
}

/**
 * Test users fallback (only used if PostgreSQL is not available)
 */
const testUsers = [
  {
    id: '1',
    email: 'superadmin@lgs.com',
    password: 'Test123!',
    name: 'Super Admin',
    role: 'SUPER_ADMIN',
  },
  {
    id: '2',
    email: 'admin@lgs.com',
    password: 'Test123!',
    name: 'Admin',
    role: 'ADMIN',
  },
  {
    id: '3',
    email: 'advisor@lgs.com',
    password: 'Test123!',
    name: 'Advisor',
    role: 'GUIA',
  },
  {
    id: '4',
    email: 'comercial@lgs.com',
    password: 'Test123!',
    name: 'Comercial',
    role: 'COMERCIAL',
  },
  {
    id: '5',
    email: 'aprobador@lgs.com',
    password: 'Test123!',
    name: 'Aprobador',
    role: 'APROBADOR',
  },
  {
    id: '6',
    email: 'd_talero@yahoo.com',
    password: 'Test123!',
    name: 'Talero',
    role: 'TALERO',
  },
  {
    id: '7',
    email: 'financiero@lgs.com',
    password: 'Test123!',
    name: 'Financiero',
    role: 'FINANCIERO',
  },
  {
    id: '8',
    email: 'servicio@lgs.com',
    password: 'Test123!',
    name: 'Servicio',
    role: 'SERVICIO',
  },
  {
    id: '9',
    email: 'readonly@lgs.com',
    password: 'Test123!',
    name: 'Solo Lectura',
    role: 'READONLY',
  },
];

export const authOptions: NextAuthOptions = {
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' }
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null
        }

        console.log('🔍 Auth Debug:', {
          inputEmail: credentials.email,
        })

        // Check env-var admin fallback (for local dev)
        const adminEmail = process.env.ADMIN_EMAIL;
        const adminPassword = process.env.ADMIN_PASSWORD;
        if (adminEmail && adminPassword &&
            credentials.email === adminEmail && credentials.password === adminPassword) {
          console.log('✅ [EnvFallback] Admin login via env vars');
          return { id: 'env-admin', email: adminEmail, name: 'Super Admin', role: 'SUPER_ADMIN' };
        }

        // Try PostgreSQL
        const pgUser = await verifyUserPostgres(credentials.email, credentials.password);
        if (pgUser) {
          return pgUser;
        }

        console.log('❌ Auth failed - Invalid credentials');
        return null;
      }
    })
  ],
  session: {
    strategy: 'jwt',
  },
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.role = (user as any).role
      }
      return token
    },
    async session({ session, token }) {
      if (token && session.user) {
        ;(session.user as any).id = token.sub
        ;(session.user as any).role = token.role
      }
      return session
    },
  },
  pages: {
    signIn: '/login',
  },
}
