import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, isAuthContext } from '@/lib/auth/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getServerEnv } from '@/lib/env';
import {
  DEFAULT_CORPORATE_SIGNATURE_CONFIG,
  getOrgCorporateSignatureConfig,
  renderCorporateSignatureHtml,
  renderCorporateSignatureText,
  resolvePublicBannerUrl,
  saveOrgCorporateSignatureConfig,
  type CorporateSignatureConfig,
} from '@/services/email/corporate-signature';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_BANNER_BYTES = 2 * 1024 * 1024; // 2 MB
const EMAIL_ASSETS_BUCKET = 'email-assets';

function getAppUrl(): string | null {
  try {
    const env = getServerEnv();
    return env.PUBLIC_URL || env.NEXT_PUBLIC_APP_URL || null;
  } catch {
    return null;
  }
}

function isValidBannerUrlInput(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) return !trimmed.includes('..');
  return /^https:\/\/[^\s]+$/i.test(trimmed);
}

/**
 * GET /api/email/signature — Retrieve organization's global corporate email signature & rendered preview
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager', 'operator', 'agent', 'viewer'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const appUrl = getAppUrl();
    const config = await getOrgCorporateSignatureConfig(auth.organizationId);
    const previewHtml = renderCorporateSignatureHtml(config, appUrl);
    const previewText = renderCorporateSignatureText(config);

    return NextResponse.json(
      {
        success: true,
        data: {
          config,
          defaultConfig: DEFAULT_CORPORATE_SIGNATURE_CONFIG,
          resolvedBannerUrl: resolvePublicBannerUrl(config.bannerImageUrl, appUrl),
          previewHtml,
          previewText,
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: unknown) {
    console.error('[API /api/email/signature GET] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load corporate signature.' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/email/signature — Update global corporate email signature or restore defaults
 */
export async function PATCH(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload.' }, { status: 400 });
    }

    const appUrl = getAppUrl();

    if (body.action === 'restore_default') {
      const restored = await saveOrgCorporateSignatureConfig(auth.organizationId, {
        ...DEFAULT_CORPORATE_SIGNATURE_CONFIG,
      });
      return NextResponse.json({
        success: true,
        message: 'Default RM Group corporate email signature restored.',
        data: {
          config: restored,
          resolvedBannerUrl: resolvePublicBannerUrl(restored.bannerImageUrl, appUrl),
          previewHtml: renderCorporateSignatureHtml(restored, appUrl),
          previewText: renderCorporateSignatureText(restored),
        },
      });
    }

    if (typeof body.bannerImageUrl === 'string' && !isValidBannerUrlInput(body.bannerImageUrl)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Signature banner image must be a publicly accessible HTTPS URL or a valid app asset path (e.g. /images/...). Local file URLs are not permitted.',
        },
        { status: 400 }
      );
    }

    const patch: Partial<CorporateSignatureConfig> = {};
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (typeof body.bannerImageUrl === 'string') {
      patch.bannerImageUrl = body.bannerImageUrl.trim() || DEFAULT_CORPORATE_SIGNATURE_CONFIG.bannerImageUrl;
    }
    if (typeof body.bannerAlt === 'string') patch.bannerAlt = body.bannerAlt.trim().slice(0, 200);
    if (typeof body.companyName === 'string') patch.companyName = body.companyName.trim().slice(0, 160);
    if (Array.isArray(body.addressLines)) {
      patch.addressLines = body.addressLines
        .map((line) => String(line ?? '').trim().slice(0, 160))
        .filter(Boolean)
        .slice(0, 8);
    } else if (typeof body.addressText === 'string') {
      patch.addressLines = body.addressText
        .split(/\r?\n/)
        .map((line) => line.trim().slice(0, 160))
        .filter(Boolean)
        .slice(0, 8);
    }
    if (typeof body.phone === 'string') patch.phone = body.phone.trim().slice(0, 60);
    if (typeof body.phoneDirect === 'string') patch.phoneDirect = body.phoneDirect.trim().slice(0, 60);
    if (typeof body.mobile === 'string') patch.mobile = body.mobile.trim().slice(0, 60);
    if (typeof body.fax === 'string') patch.fax = body.fax.trim().slice(0, 60);
    if (typeof body.usPhone === 'string') patch.usPhone = body.usPhone.trim().slice(0, 60);
    if (typeof body.website === 'string') patch.website = body.website.trim().slice(0, 200);
    if (typeof body.disclaimer === 'string') patch.disclaimer = body.disclaimer.trim().slice(0, 4000);

    const saved = await saveOrgCorporateSignatureConfig(auth.organizationId, patch);

    return NextResponse.json({
      success: true,
      message: 'Corporate email signature saved.',
      data: {
        config: saved,
        resolvedBannerUrl: resolvePublicBannerUrl(saved.bannerImageUrl, appUrl),
        previewHtml: renderCorporateSignatureHtml(saved, appUrl),
        previewText: renderCorporateSignatureText(saved),
      },
    });
  } catch (err: unknown) {
    console.error('[API /api/email/signature PATCH] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update corporate signature.' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/email/signature — Upload and replace the corporate signature banner image via Supabase Storage
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request, {
    allowedRoles: ['admin', 'manager'],
  });
  if (!isAuthContext(auth)) return auth;

  try {
    const formData = await request.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: 'Image file is required.' }, { status: 400 });
    }

    const mimeType = (file.type || '').toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      return NextResponse.json(
        { success: false, error: 'Only JPG, PNG, or WebP banner images are supported.' },
        { status: 400 }
      );
    }

    if (file.size > MAX_BANNER_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Signature banner image must be 2 MB or smaller.' },
        { status: 400 }
      );
    }

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const buffer = Buffer.from(await file.arrayBuffer());
    const db = createAdminClient();

    // Ensure public bucket exists
    const { data: buckets } = await db.storage.listBuckets();
    const hasBucket = Array.isArray(buckets) && buckets.some((b) => b.name === EMAIL_ASSETS_BUCKET);
    if (!hasBucket) {
      const { error: bucketErr } = await db.storage.createBucket(EMAIL_ASSETS_BUCKET, {
        public: true,
        fileSizeLimit: MAX_BANNER_BYTES,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      });
      if (bucketErr && !bucketErr.message.toLowerCase().includes('already exists')) {
        throw new Error(`Could not initialize email-assets storage bucket: ${bucketErr.message}`);
      }
    }

    const objectPath = `${auth.organizationId}/signature-banner-${Date.now()}.${ext}`;
    const { error: uploadErr } = await db.storage.from(EMAIL_ASSETS_BUCKET).upload(objectPath, buffer, {
      contentType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
      upsert: true,
      cacheControl: '31536000',
    });

    if (uploadErr) {
      throw new Error(`Banner upload failed: ${uploadErr.message}`);
    }

    const { data: publicUrlData } = db.storage.from(EMAIL_ASSETS_BUCKET).getPublicUrl(objectPath);
    const publicUrl = publicUrlData?.publicUrl;
    if (!publicUrl || !/^https:\/\//i.test(publicUrl)) {
      throw new Error('Could not obtain a public HTTPS URL for the uploaded signature banner.');
    }

    const saved = await saveOrgCorporateSignatureConfig(auth.organizationId, {
      bannerImageUrl: publicUrl,
    });
    const appUrl = getAppUrl();

    return NextResponse.json({
      success: true,
      message: 'Corporate signature banner image updated.',
      data: {
        bannerImageUrl: publicUrl,
        config: saved,
        resolvedBannerUrl: resolvePublicBannerUrl(saved.bannerImageUrl, appUrl),
        previewHtml: renderCorporateSignatureHtml(saved, appUrl),
        previewText: renderCorporateSignatureText(saved),
      },
    });
  } catch (err: unknown) {
    console.error('[API /api/email/signature POST] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to upload banner image.' },
      { status: 500 }
    );
  }
}
