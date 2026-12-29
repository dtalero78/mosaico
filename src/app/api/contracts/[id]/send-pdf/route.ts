import 'server-only';
import { handler, successResponse } from '@/lib/api-helpers';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { query, queryOne, queryMany } from '@/lib/postgres';
import { fillContractTemplate } from '@/lib/contract-template-filler';
import { buildContractHtml, buildContractPdfOptions, buildContractFileBase } from '@/lib/contract-pdf';
import { isContratoPrueba } from '@/lib/contrato-prueba';
import { getAsesorInfo } from '@/lib/asesor';
import { htmlToPdfBuffer } from '@/lib/pdf';
import { archiveContractPdfBuffer } from '@/services/contract-archive.service';
import { templatePlataformaFor } from '@/lib/contract-template';

// Línea propia de MOSAICO (+56 9 7981 9760). El env var manda si está seteado.
const WHAPI_TOKEN = process.env.WHAPI_TOKEN || 'h2vjBWeG8csEl45GIuKgOr5pvGwCVTbu';

export const POST = handler(async (_request, { params }) => {
  const titularId = params.id;

  // 1. Load full contract data
  const titular = await queryOne(
    `SELECT * FROM "PEOPLE" WHERE "_id" = $1`,
    [titularId]
  );
  if (!titular) throw new NotFoundError('Titular', titularId);
  // Contrato de prueba (PRB-): SÍ se envía. Antes se rechazaba aquí; ahora el
  // contrato de prueba se ejercita de punta a punta y lo que sale va marcado —
  // buildContractHtml le pone la marca de agua "CONTRATO DE PRUEBA SIN VALIDEZ
  // LEGAL" repetida en todas las páginas. Lo único que NO hace es archivarse en
  // Drive (más abajo): CONTRATOS MOS es de donde se bajan los contratos reales
  // y meterle pruebas la vuelve poco fiable.
  const esPrueba = isContratoPrueba(titular.contrato);
  if (!titular.celular) throw new ValidationError('El titular no tiene celular registrado');
  if (!titular.plataforma) throw new ValidationError('El titular no tiene plataforma asignada');

  // Beneficiarios = all PEOPLE with same contrato number, excluding the titular
  const beneficiarios = await queryMany(
    `SELECT * FROM "PEOPLE" WHERE "contrato" = $1 AND "_id" != $2 ORDER BY "_createdDate" ASC`,
    [titular.contrato, titularId]
  );

  // FINANCIEROS se busca por "contrato" (la tabla no tiene titularId / éste columna
  // legacy quedó NULL en la migración). Mismo patrón que el endpoint público
  // /api/consent/[id]/contract-data — antes este endpoint usaba titularId y por eso
  // los placeholders financieros del PDF (totalPlan/valorCuota/saldo/...) salían vacíos.
  const financial = titular.contrato
    ? await queryOne(
        `SELECT * FROM "FINANCIEROS" WHERE "contrato" = $1
         ORDER BY "_createdDate" DESC LIMIT 1`,
        [titular.contrato]
      )
    : null;

  // 2. Fetch contract template (IMPULSA usa plantilla propia; si no, la de su plataforma)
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
  if (!templateRow?.template) throw new NotFoundError('ContractTemplate', templatePlat);

  // 3. Build consent data if available
  const consentRaw = titular.consentimientoDeclarativo;
  const consentObj = typeof consentRaw === 'string' ? JSON.parse(consentRaw) : consentRaw;
  const consentData = consentObj?.aceptado || consentObj?.declaracionAceptada
    ? { hasConsent: true, consent: consentObj, hash: titular.hashConsentimiento }
    : { hasConsent: false };

  // 3b. Resolve ejecutivo comercial (asesor) — incluido al final del bloque de consentimiento.
  const asesorInfo = await getAsesorInfo((titular as any).asesor, (titular as any).asesorMail);

  // 4. Fill template with data (full contract text)
  const contractText = fillContractTemplate(
    templateRow.template,
    titular,
    beneficiarios,
    financial,
    consentData,
    asesorInfo,
  );

  // 5. HTML + presentación (membrete con logo y "Página X de Y") compartidos con
  //    regenerate-drive y auto-approve, para que los tres PDFs salgan idénticos.
  const htmlContent = buildContractHtml(contractText, titular.contrato);

  // 6. Generar el PDF con Chromium propio (bytes en memoria, sin terceros).
  const pdfBytes = await htmlToPdfBuffer(
    htmlContent,
    buildContractPdfOptions(titular.contrato, titular.esCursoImpulsa === true),
  );

  // 7. Archivar el PDF (Drive propio si está configurado, si no BSL→LGS) en
  //    paralelo con el envío de WhatsApp, con el mismo nombre MOS_<contrato>
  //    que auto-approve/autoaprobar/regenerate-drive.
  const uploadPromise = esPrueba
    ? Promise.resolve({} as any)
    : archiveContractPdfBuffer(
        pdfBytes,
        buildContractFileBase(titular.contrato, titularId),
      ).then(r => r.driveUpload).catch(() => ({}));

  // 8. Enviar el PDF por Whapi como base64 (no depende de ninguna URL externa)
  const phone = titular.celular.toString().replace(/\D/g, '');
  // Filename: primerNombre + primerApellido + numeroId
  const nameParts = [titular.primerNombre, titular.primerApellido, titular.numeroId].filter(Boolean);
  const filename = nameParts.length > 0
    ? `${nameParts.join(' ')}.pdf`
    : `Contrato-MOSAICO.pdf`;

  const whapiRes = await fetch('https://gate.whapi.cloud/messages/document', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'authorization': `Bearer ${WHAPI_TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      to: phone,
      media: `data:application/pdf;name=${encodeURIComponent(filename)};base64,${pdfBytes.toString('base64')}`,
      filename,
      caption: `Hola ${titular.primerNombre || ''}, adjunto encontrarás tu contrato con MOSAICO. 📄`,
    }),
  });

  const uploadData = await uploadPromise;

  if (!whapiRes.ok) {
    const err = await whapiRes.text();
    throw new Error(`Whapi error ${whapiRes.status}: ${err}`);
  }

  const whapiData = await whapiRes.json();

  // Deja constancia del envío. Se registra aquí y no desde el navegador porque
  // este es el punto donde consta que el PDF salió de verdad: si Whapi falla,
  // el throw de arriba corta antes y no se marca nada. Best-effort — el PDF ya
  // le llegó al titular, así que un fallo al anotarlo no debe volverse un error
  // en pantalla. COALESCE conserva el primer envío.
  try {
    await query(
      `UPDATE "PEOPLE" SET "pdfEnviadoEn" = COALESCE("pdfEnviadoEn", NOW()) WHERE "_id" = $1`,
      [params.id]
    );
  } catch (err: any) {
    console.warn('[send-pdf] no se pudo registrar pdfEnviadoEn:', err?.message || err);
  }

  return successResponse({
    pdfUrl: null,
    driveUpload: uploadData,
    whatsapp: whapiData,
    sentTo: phone,
  });
});
