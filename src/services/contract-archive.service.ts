import 'server-only';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { ValidationError } from '@/lib/errors';
import { htmlToPdfBuffer } from '@/lib/pdf';
import { putBuffer, deleteObject, getPresignedGetUrl } from '@/lib/spaces';
import { fillContractTemplate } from '@/lib/contract-template-filler';
import { buildContractHtml, buildContractPdfOptions, buildContractFileBase } from '@/lib/contract-pdf';
import { isContratoPrueba } from '@/lib/contrato-prueba';
import { getAsesorInfo } from '@/lib/asesor';
import { isDriveConfigured, uploadPdfToDrive } from '@/lib/gdrive';
import { templatePlataformaFor } from '@/lib/contract-template';

/**
 * Genera el PDF del contrato y lo archiva. Extraído de
 * `api/consent/[id]/auto-approve/route.ts` para compartirlo con el "Autoaprobar"
 * del centro de aprobación y con `send-pdf`.
 *
 * **Destino único (Drive propio o BSL) decidido en `archiveContractPdfBuffer`**:
 * si `isDriveConfigured()` sube a la Unidad compartida propia (carpeta CONTRATOS
 * MOS); si no, cae a bsl-utilidades → carpeta de LGS (`empresa: 'LGS'`). Como los
 * tres flujos por-URL usan este helper, todos migran a Drive a la vez al cargar
 * las credenciales — nunca quedan repartidos en dos carpetas.
 */

const BSL_UPLOAD_URL = 'https://bsl-utilidades-yp78a.ondigitalocean.app/subir-pdf-directo';

/**
 * Deja constancia (PEOPLE.driveArchivadoEn) de que el PDF del contrato quedó en el Drive propio:
 * el Libro de Producción lo usa para el motivo "Sin Drive". `filenameBase` = MOS_<contrato>.
 * Best-effort: un fallo aquí nunca debe romper el archivado.
 */
async function marcarContratoEnDrive(filenameBase: string): Promise<void> {
  const m = /^MOS_(.+)$/.exec(filenameBase);
  if (!m || m[1].startsWith('SIN-CONTRATO')) return;
  try {
    await query(`UPDATE "PEOPLE" SET "driveArchivadoEn" = NOW() WHERE "tipoUsuario" = 'TITULAR' AND "contrato" = $1`, [m[1]]);
  } catch (e) { console.error('marcarContratoEnDrive:', e); }
}

/**
 * Puente temporal a bsl-utilidades → carpeta de LGS. BSL sólo acepta una URL, así
 * que el PDF pasa unos minutos por un objeto privado del bucket propio (firmado
 * 10 min) que se borra al terminar. `documento` es lo que BSL usa para NOMBRAR el archivo.
 */
async function subirPdfABsl(pdf: Buffer, baseName: string): Promise<any> {
  const tmpKey = `contratos-tmp/${baseName}-${Date.now()}.pdf`;
  try {
    await putBuffer(tmpKey, pdf, 'application/pdf');
    const pdfUrl = await getPresignedGetUrl(tmpKey, 600);
    const uploadRes = await fetch(BSL_UPLOAD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdfUrl, documento: baseName, empresa: 'LGS' }),
    });
    const driveUpload: any = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok || driveUpload?.error) {
      throw new Error(`bsl-utilidades: ${driveUpload?.error || uploadRes.status}`);
    }
    return driveUpload;
  } finally {
    await deleteObject(tmpKey).catch(() => {});
  }
}

/**
 * Archiva un PDF ya generado (bytes) en el destino vigente: Drive propio si está
 * configurado, si no el puente BSL. `filenameBase` = MOS_<contrato> (mismo nombre
 * en todos los flujos).
 */
export async function archiveContractPdfBuffer(
  pdf: Buffer,
  filenameBase: string
): Promise<{ via: 'drive' | 'bsl'; driveUpload: any; webViewLink: string | null }> {
  if (isDriveConfigured()) {
    const up = await uploadPdfToDrive(pdf, `${filenameBase}.pdf`);
    await marcarContratoEnDrive(filenameBase);
    return { via: 'drive', driveUpload: up, webViewLink: up.webViewLink };
  }
  const driveUpload = await subirPdfABsl(pdf, filenameBase).catch(() => ({ error: 'Drive upload failed' }));
  return { via: 'bsl', driveUpload, webViewLink: null };
}

export interface ConsentBlock {
  hasConsent: boolean;
  consent: any;
  hash: string;
}

export interface ContractArchiveResult {
  ok: boolean;
  reason?: string;      // por qué no se archivó (sin plataforma, sin plantilla, etc.)
  pdfUrl: string | null;
  driveUpload: any;
}

/**
 * Arma el HTML del contrato (datos + plantilla + membrete). SIN llamadas de red —
 * testeable de forma aislada. Devuelve null si faltan datos para renderizarlo.
 */
export async function buildContractHtmlForTitular(
  titularId: string,
  consent?: ConsentBlock | null
): Promise<{ html: string; contrato: string; isImpulsa: boolean } | { html: null; reason: string }> {
  const titular = await queryOne(`SELECT * FROM "PEOPLE" WHERE "_id" = $1`, [titularId]);
  if (!titular) return { html: null, reason: 'titular no encontrado' };
  if (!titular.plataforma || !titular.contrato) {
    return { html: null, reason: 'sin plataforma o sin número de contrato' };
  }

  const beneficiarios = await queryMany(
    `SELECT * FROM "PEOPLE" WHERE "contrato" = $1 AND "_id" != $2 ORDER BY "_createdDate" ASC`,
    [titular.contrato, titularId]
  );

  // FINANCIEROS por "contrato" (la columna titularId legacy quedó NULL en la migración).
  const financial = await queryOne(
    `SELECT * FROM "FINANCIEROS" WHERE "contrato" = $1 ORDER BY "_createdDate" DESC LIMIT 1`,
    [titular.contrato]
  );

  const templatePlat = templatePlataformaFor(titular);
  let templateRow = await queryOne(
    `SELECT "template" FROM "ContractTemplates" WHERE "plataforma" = $1`,
    [templatePlat]
  );
  if (!templateRow) {
    templateRow = await queryOne(
      `SELECT "template" FROM "ContractTemplates" WHERE LOWER("plataforma") = LOWER($1)`,
      [templatePlat]
    );
  }
  if (!templateRow?.template) return { html: null, reason: 'sin plantilla para la plataforma' };

  // Bloque de consentimiento: el pasado por parámetro, o el ya guardado en PEOPLE.
  let consentData: ConsentBlock | undefined;
  if (consent) {
    consentData = consent;
  } else if (titular.hashConsentimiento) {
    const stored = typeof titular.consentimientoDeclarativo === 'string'
      ? (() => { try { return JSON.parse(titular.consentimientoDeclarativo); } catch { return null; } })()
      : titular.consentimientoDeclarativo;
    consentData = { hasConsent: true, consent: stored, hash: titular.hashConsentimiento };
  }

  const asesorInfo = await getAsesorInfo((titular as any).asesor, (titular as any).asesorMail);
  const contractText = fillContractTemplate(
    templateRow.template,
    titular,
    beneficiarios,
    financial,
    consentData as any,
    asesorInfo,
  );

  return {
    html: buildContractHtml(contractText, titular.contrato),
    contrato: titular.contrato,
    isImpulsa: titular.esCursoImpulsa === true,
  };
}

export interface RegeneracionDrive {
  destino: 'DRIVE_MOSAICO' | 'DRIVE_LGS_TEMPORAL';
  archivo: string;
  driveUpload: any;
  pdfBytes: number;
  contrato: string;
}

/**
 * Regenera el PDF del contrato con Chromium propio y lo sube a Drive. NO envía
 * WhatsApp. Es lo que hace Mantenimiento › Generar Contrato, y lo reusa la
 * aprobación de contratos migrados.
 *
 * Destino: el Drive propio (carpeta CONTRATOS MOS), que sobreescribe por nombre
 * (`MOS_<contrato>.pdf`); si no está configurado, el puente bsl-utilidades →
 * carpeta de LGS, que sólo acepta una URL y por eso el PDF pasa unos minutos por
 * el bucket propio. Los contratos de prueba no se archivan.
 *
 * Lanza ValidationError cuando el contrato no se puede renderizar o es de prueba.
 */
export async function regenerarContratoEnDrive(titularId: string): Promise<RegeneracionDrive> {
  const built = await buildContractHtmlForTitular(titularId);
  if (built.html === null) throw new ValidationError(`No se puede generar el contrato: ${built.reason}.`);
  if (isContratoPrueba(built.contrato)) {
    throw new ValidationError('Es un contrato de prueba: no se archiva en Drive.');
  }

  const pdf = await htmlToPdfBuffer(built.html, buildContractPdfOptions(built.contrato, built.isImpulsa));
  const baseName = buildContractFileBase(built.contrato, titularId);

  if (isDriveConfigured()) {
    const driveUpload = await uploadPdfToDrive(pdf, `${baseName}.pdf`);
    await marcarContratoEnDrive(baseName);
    return { destino: 'DRIVE_MOSAICO', archivo: `${baseName}.pdf`, driveUpload, pdfBytes: pdf.length, contrato: built.contrato };
  }

  // Puente temporal a la carpeta de LGS (lanza si BSL rechaza).
  const driveUpload = await subirPdfABsl(pdf, baseName);
  return { destino: 'DRIVE_LGS_TEMPORAL', archivo: `${baseName}.pdf`, driveUpload, pdfBytes: pdf.length, contrato: built.contrato };
}

/**
 * Genera el PDF con Chromium propio y lo archiva (Drive propio o puente BSL).
 * Best-effort: el llamador decide si un fallo aquí debe o no romper su flujo.
 * `filenameBase` = MOS_<contrato> (mismo nombre para todos los flujos). Ya no hay
 * URL temporal de un tercero: `pdfUrl` queda en null (nadie en la UI la usa).
 */
export async function generateAndArchiveContractPdf(
  titularId: string,
  consent?: ConsentBlock | null
): Promise<ContractArchiveResult> {
  const built = await buildContractHtmlForTitular(titularId, consent);
  if (built.html === null) {
    return { ok: false, reason: built.reason, pdfUrl: null, driveUpload: null };
  }

  let pdf: Buffer;
  try {
    pdf = await htmlToPdfBuffer(built.html, buildContractPdfOptions(built.contrato, built.isImpulsa));
  } catch (e: any) {
    return { ok: false, reason: `PDF: ${e?.message || e}`, pdfUrl: null, driveUpload: null };
  }

  // Un contrato de prueba (PRB-) genera su PDF —marcado— pero NO se archiva:
  // CONTRATOS MOS es la carpeta de la que se bajan los contratos reales.
  if (isContratoPrueba(built.contrato)) return { ok: true, pdfUrl: null, driveUpload: null };

  const archived = await archiveContractPdfBuffer(pdf, buildContractFileBase(built.contrato, titularId));
  return { ok: true, pdfUrl: null, driveUpload: archived.driveUpload };
}
