/**
 * Shared Valibot API procedure contracts for HTML Artifact routes
 * (`/api/artifact-html` ephemeral preview registration and
 * `/api/html-artifacts` durable HTML artifact CRUD).
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const ARTIFACT_API_PATHS = Object.freeze({
  registerPreviewHtml: "/api/artifact-html",
  htmlArtifacts: "/api/html-artifacts",
} as const);

const NonEmptyString = v.pipe(v.string(), v.minLength(1));

export const ArtifactHtmlRegisterInputSchema = v.object({
  html: NonEmptyString,
});

export const ArtifactHtmlRegisterOutputSchema = v.object({
  id: NonEmptyString,
  url: NonEmptyString,
});

export const HtmlArtifactActionInputSchema = v.variant("action", [
  v.object({
    action: v.literal("create"),
    title: v.optional(v.string()),
    html: NonEmptyString,
    dialogKey: v.optional(v.string()),
  }),
  v.object({
    action: v.literal("read"),
    id: NonEmptyString,
  }),
  v.object({
    action: v.literal("update"),
    id: NonEmptyString,
    title: v.optional(v.string()),
    html: v.optional(v.string()),
  }),
  v.object({
    action: v.literal("list"),
    dialogKey: v.optional(v.string()),
  }),
]);

export const artifactHtmlRegisterContract = defineApiContract({
  method: "POST",
  path: ARTIFACT_API_PATHS.registerPreviewHtml,
  auth: "required",
  input: ArtifactHtmlRegisterInputSchema,
  output: ArtifactHtmlRegisterOutputSchema,
});

export const htmlArtifactsContract = defineApiContract({
  method: "POST",
  path: ARTIFACT_API_PATHS.htmlArtifacts,
  auth: "required",
  input: HtmlArtifactActionInputSchema,
  output: v.record(v.string(), v.unknown()),
});

export const ARTIFACT_API_CONTRACTS = Object.freeze([
  artifactHtmlRegisterContract,
  htmlArtifactsContract,
] as const);

export type ArtifactHtmlRegisterInput = v.InferOutput<typeof ArtifactHtmlRegisterInputSchema>;
export type HtmlArtifactActionInput = v.InferOutput<typeof HtmlArtifactActionInputSchema>;
