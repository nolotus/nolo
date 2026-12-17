// packages/render/table/TableFormView.tsx
// 原生表单视图组件：字段与校验直接派生自 TableMeta + tableJsonSchema.ts，
// 通过既有 Table Mutation（addRow / onSubmitRow）提交，支持 Public Intake 范围约束提示。

import React, { useEffect, useMemo, useRef, useState } from "react";
import Button from "render/web/ui/Button";
import type { TableFormViewConfig, TableMeta } from "./types";
import {
  buildInitialFormValues,
  deriveFormFieldsFromTableMeta,
  validateFormSubmission,
} from "./formViewEngine";

export interface TableFormViewProps {
  tableMeta: Pick<
    TableMeta,
    "tableId" | "displayName" | "description" | "schemaVersion" | "columns" | "publicIntake"
  >;
  config?: TableFormViewConfig;
  onSubmitRow: (values: Record<string, unknown>) => Promise<void> | void;
}

export const TableFormView: React.FC<TableFormViewProps> = ({
  tableMeta,
  config,
  onSubmitRow,
}) => {
  const descriptor = useMemo(
    () => deriveFormFieldsFromTableMeta(tableMeta, config),
    [tableMeta, config],
  );

  const [values, setValues] = useState<Record<string, unknown>>(() =>
    buildInitialFormValues(descriptor.fields),
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fieldSignature = useMemo(
    () => descriptor.fields.map((f) => `${f.columnId}:${f.name}`).join("|"),
    [descriptor.fields],
  );

  const mountedRef = useRef(true);
  const submitGenerationRef = useRef(0);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    submitGenerationRef.current += 1;
    submittingRef.current = false;
    setValues(buildInitialFormValues(descriptor.fields));
    setFieldErrors({});
    setSubmitError(null);
    setSubmitSuccess(null);
    setIsSubmitting(false);
    return () => {
      mountedRef.current = false;
      submitGenerationRef.current += 1;
      submittingRef.current = false;
    };
  }, [fieldSignature]);

  const handleFieldChange = (name: string, nextValue: unknown) => {
    setValues((prev) => ({ ...prev, [name]: nextValue }));
    setFieldErrors((prev) => {
      if (!prev[name]) return prev;
      const { [name]: _removed, ...rest } = prev;
      return rest;
    });
    setSubmitSuccess(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current) return;
    setSubmitError(null);
    setSubmitSuccess(null);

    const validation = validateFormSubmission(tableMeta, values, config);
    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      const inlineErrors = new Set(Object.values(validation.fieldErrors));
      setSubmitError(validation.errors.filter((error) => !inlineErrors.has(error)).join(" ") || null);
      return;
    }

    const submitGeneration = submitGenerationRef.current;
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      await onSubmitRow(validation.values);
      if (!mountedRef.current || submitGeneration !== submitGenerationRef.current) return;
      setFieldErrors({});
      setSubmitSuccess(config?.successMessage || "已提交并写入数据表");
      if (config?.resetAfterSubmit !== false) {
        setValues(buildInitialFormValues(descriptor.fields));
      }
    } catch (err: any) {
      if (!mountedRef.current || submitGeneration !== submitGenerationRef.current) return;
      setSubmitError(err?.message || "提交失败，请重试");
    } finally {
      if (mountedRef.current && submitGeneration === submitGenerationRef.current) {
        submittingRef.current = false;
        setIsSubmitting(false);
      }
    }
  };

  return (
    <div className="table-native-view table-form-view" data-testid="table-form-view">
      {descriptor.publicIntakeMode && (
        <div
          className="table-native-view__notice"
          data-testid="table-form-public-intake-notice"
        >
          公开表单模式（复用 Public Intake 白名单
          {descriptor.publicIntakeSlug ? `：${descriptor.publicIntakeSlug}` : ""}
          ），不会自动暴露整张表数据。
        </div>
      )}

      {descriptor.fields.length === 0 ? (
        <div className="table-native-view__empty" data-testid="table-form-empty">
          当前没有可填写的字段
        </div>
      ) : (
        <form className="table-form-view__form" onSubmit={handleSubmit} noValidate>
          {descriptor.fields.map((field) => {
            const val = values[field.name];
            const error = fieldErrors[field.name];
            const inputId = `table-form-field-${field.columnId}`;

            return (
              <div key={field.columnId} className="table-form-view__field">
                <label className="table-form-view__label" htmlFor={inputId}>
                  <span>{field.label}</span>
                  {field.required && (
                    <span className="table-form-view__required" aria-hidden="true">
                      *
                    </span>
                  )}
                </label>

                {field.description && (
                  <div className="table-form-view__description">{field.description}</div>
                )}

                {field.inputKind === "checkbox" ? (
                  <input
                    id={inputId}
                    name={field.name}
                    type="checkbox"
                    checked={Boolean(val)}
                    onChange={(ev) => handleFieldChange(field.name, ev.target.checked)}
                  />
                ) : field.inputKind === "select" && field.enumOptions ? (
                  <select
                    id={inputId}
                    name={field.name}
                    className="table-form-view__input"
                    value={String(val ?? "")}
                    onChange={(ev) => handleFieldChange(field.name, ev.target.value)}
                  >
                    <option value="">请选择...</option>
                    {field.enumOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : field.inputKind === "textarea_json" ? (
                  <textarea
                    id={inputId}
                    name={field.name}
                    className="table-form-view__textarea"
                    rows={3}
                    value={typeof val === "string" ? val : JSON.stringify(val ?? "")}
                    onChange={(ev) => handleFieldChange(field.name, ev.target.value)}
                    placeholder={field.format === "geojson" ? '{"type":"Point","coordinates":[0,0]}' : "{}"}
                  />
                ) : field.inputKind === "multi_select" ? (
                  <input
                    id={inputId}
                    name={field.name}
                    type="text"
                    className="table-form-view__input"
                    value={Array.isArray(val) ? val.join(", ") : String(val ?? "")}
                    onChange={(ev) => handleFieldChange(field.name, ev.target.value)}
                    placeholder={
                      field.enumOptions?.length
                        ? `逗号分隔：${field.enumOptions.join(", ")}`
                        : "多个选项用逗号分隔"
                    }
                  />
                ) : (
                  <input
                    id={inputId}
                    name={field.name}
                    type={field.inputKind === "uri" ? "url" : field.inputKind}
                    className="table-form-view__input"
                    value={String(val ?? "")}
                    min={field.minimum}
                    max={field.maximum}
                    minLength={field.minLength}
                    maxLength={field.maxLength}
                    required={field.required}
                    onChange={(ev) => handleFieldChange(field.name, ev.target.value)}
                  />
                )}

                {error && (
                  <div
                    className="table-form-view__error"
                    data-testid={`form-error-${field.name}`}
                    role="alert"
                  >
                    {error}
                  </div>
                )}
              </div>
            );
          })}

          {submitError && (
            <div className="table-form-view__error" role="alert">
              {submitError}
            </div>
          )}
          {submitSuccess && (
            <div className="table-form-view__success" data-testid="table-form-success" role="status">
              {submitSuccess}
            </div>
          )}

          <div className="table-form-view__actions">
            <Button type="submit" variant="primary" size="small" disabled={isSubmitting}>
              {isSubmitting ? "提交中..." : config?.submitLabel || "提交记录"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
};

export default TableFormView;
