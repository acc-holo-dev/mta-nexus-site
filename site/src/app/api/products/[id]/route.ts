import { AppError } from "@nexus/domain";
import { consumeRateLimit } from "@nexus/security";
import { editProductDetailsSchema } from "@nexus/validation";
import type { NextRequest } from "next/server";
import { productsApiCopy } from "../../../../features/resources/products-api-copy";
import { readBoundedJson, requireServerJsonContentType } from "../../../../lib/http/bounded-json";
import { withBrowserMutation } from "../../../../lib/http/browser-route-adapter";
import { localeAppErrorText } from "../../../../lib/http/locale-app-error";
import { resolveLocale } from "../../../../lib/i18n";
import {
  createRequestLogContext,
  jsonWithRequestId,
  logRequestEvent,
  type RequestLogContext,
} from "../../../../lib/platform/observability";
import { authService } from "../../../../lib/services/accounts/auth-service";
import { productService } from "../../../../lib/services/commerce/product-service";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie",
};

const noStoreHeaders = {
  "Cache-Control": "no-store",
};

function privateJson(context: RequestLogContext, body: unknown, status = 200) {
  return jsonWithRequestId(context, body, {
    status,
    headers: privateHeaders,
  });
}

export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ id: string }>;
  },
) {
  const context = createRequestLogContext(request);
  const copy = productsApiCopy(resolveLocale(request.cookies.get("nexus_locale")?.value));

  try {
    const { id } = await params;
    const product = await productService.getProductById(id);

    if (!product) {
      return jsonWithRequestId(
        context,
        { error: copy.notFound },
        {
          status: 404,
          headers: noStoreHeaders,
        },
      );
    }

    return Response.json(
      {
        id: product.id,
        title: product.title,
        slug: product.slug,
        type: product.type,
        authorId: product.authorId,
        organizationId: product.organizationId,
        price: product.price,
        currency: product.currency || "USD",
        licenseModel: product.licenseModel,
        currentVersion: product.currentVersion,
        thumbnailUrl: product.thumbnailUrl,
      },
      { headers: noStoreHeaders },
    );
  } catch (error) {
    logRequestEvent({
      level: "error",
      event: "product.detail_failed",
      context,
      status: 503,
      error,
    });
    return jsonWithRequestId(
      context,
      {
        error: copy.detailsUnavailable,
      },
      {
        status: 503,
        headers: noStoreHeaders,
      },
    );
  }
}

export const PATCH = withBrowserMutation(
  async (
    request: NextRequest,
    {
      params,
    }: {
      params: Promise<{ id: string }>;
    },
  ) => {
    const context = createRequestLogContext(request);
    const copy = productsApiCopy(resolveLocale(request.cookies.get("nexus_locale")?.value));

    try {
      const actor = await authService.getSession(request.cookies.get("nexus_session")?.value);
      if (!actor) {
        return privateJson(
          context,
          { code: "UNAUTHORIZED", error: copy.authenticationRequired },
          401,
        );
      }

      requireServerJsonContentType(request);
      if (request.headers.get("sec-fetch-site") === "cross-site")
        throw new AppError("Cross-site mutation is forbidden", 403, "FORBIDDEN");

      const { id } = await params;
      if (!(await productService.getManagedProduct(id, actor))) {
        return privateJson(context, { code: "NOT_FOUND", error: copy.notFound }, 404);
      }

      const limit = await consumeRateLimit("contentCreation", actor.id);
      if (!limit.success) {
        return privateJson(
          context,
          {
            code: "RATE_LIMIT_EXCEEDED",
            error: copy.rateLimitExceeded,
          },
          429,
        );
      }

      const revision = request.headers.get("if-match");
      if (revision === null)
        return privateJson(
          context,
          {
            code: "PRODUCT_METADATA_REVISION_REQUIRED",
            error: copy.metadataRevisionRequired,
          },
          428,
        );
      let expectedUpdatedAt: Date | undefined;
      if (revision !== null) {
        if (!/^"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z"$/u.test(revision)) {
          return privateJson(
            context,
            {
              code: "PRODUCT_METADATA_INVALID",
              error: copy.metadataInvalid,
            },
            400,
          );
        }

        const timestamp = revision.slice(1, -1);
        expectedUpdatedAt = new Date(timestamp);
        if (
          !Number.isFinite(expectedUpdatedAt.getTime()) ||
          expectedUpdatedAt.toISOString() !== timestamp
        ) {
          return privateJson(
            context,
            {
              code: "PRODUCT_METADATA_INVALID",
              error: copy.metadataInvalid,
            },
            400,
          );
        }
      }

      const parsed = editProductDetailsSchema.safeParse(await readBoundedJson(request, 32768));
      if (!parsed.success) {
        return privateJson(
          context,
          {
            code: "PRODUCT_METADATA_INVALID",
            error: copy.metadataInvalid,
          },
          400,
        );
      }

      const product = expectedUpdatedAt
        ? await productService.updateProductDetails(id, parsed.data, actor, expectedUpdatedAt)
        : await productService.updateProductDetails(id, parsed.data, actor);

      return privateJson(context, {
        product: {
          id: product.id,
          title: product.title,
          shortDescription: product.shortDescription,
          description: product.description,
          tags: product.tags,
          status: product.status,
          metadataReviewRequired: product.metadataReviewRequired === true,
          updatedAt: product.updatedAt,
        },
      });
    } catch (error) {
      if (error instanceof AppError) {
        return privateJson(
          context,
          {
            code: error.code,
            error: localeAppErrorText(
              error,
              {
                unauthorized: copy.authenticationRequired,
                forbidden: copy.forbidden,
                notFound: copy.notFound,
                unsupportedMediaType: copy.unsupportedMediaType,
                requestBodyTooLarge: copy.requestBodyTooLarge,
                invalidBodyLength: copy.invalidBodyLength,
                requestBodyTimeout: copy.requestBodyTimeout,
                failed: copy.updateFailed,
              },
              {
                PRODUCT_METADATA_CONFLICT: copy.metadataConflict,
                PRODUCT_METADATA_INVALID: copy.metadataInvalid,
                PRODUCT_METADATA_REVISION_REQUIRED: copy.metadataRevisionRequired,
                RATE_LIMIT_EXCEEDED: copy.rateLimitExceeded,
                RATE_LIMITED: copy.rateLimitExceeded,
              },
            ),
          },
          error.statusCode,
        );
      }

      logRequestEvent({
        level: "error",
        event: "product.update_failed",
        context,
        status: 500,
        error,
      });
      return privateJson(
        context,
        {
          code: "RESOURCE_UPDATE_FAILED",
          error: copy.updateFailed,
        },
        500,
      );
    }
  },
);
