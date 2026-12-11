// 文件路径: packages/chat/web/ImageConfigRow.tsx

import * as stylex from "@stylexjs/stylex";
import { messageInputStyles } from "./messageInputStyles";
import "./chatStylexEscapeHatch.css";
import React from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { Select, SelectItem } from "render/web/ui/Select";

type ImageSizeKey = "1K" | "2K" | "4K" | "8K";

interface ImageUiConfigForRow {
  supportedAspectRatios: string[];
  supportedImageSizes: ImageSizeKey[];
  pricePerImage?: number;
  waitHint?: string;
  defaultImageProfileKey?: "speed" | "quality";
  imageProfiles?: Array<{
    key: "speed" | "quality";
    label: string;
  }>;
}

interface ImageConfigRowProps {
  aspectRatio?: string;
  imageSize?: ImageSizeKey;
  imageProfileKey?: "speed" | "quality";
  imageUiConfig: ImageUiConfigForRow;
  onAspectRatioChange: (value?: string) => void;
  onImageSizeChange: (value?: ImageSizeKey) => void;
  onImageProfileChange: (value?: "speed" | "quality") => void;
}

const ImageConfigRow: React.FC<ImageConfigRowProps> = ({
  aspectRatio,
  imageSize,
  imageProfileKey,
  imageUiConfig,
  onAspectRatioChange,
  onImageSizeChange,
  onImageProfileChange,
}) => {
  const { t } = useTranslation("chat");

  const {
    supportedAspectRatios,
    supportedImageSizes,
    pricePerImage,
    waitHint,
    defaultImageProfileKey,
    imageProfiles = [],
  } = imageUiConfig;

  // 没有任何配置时，不展示
  if (
    !supportedAspectRatios.length &&
    !supportedImageSizes.length &&
    typeof pricePerImage !== "number" &&
    !waitHint &&
    imageProfiles.length === 0
  ) {
    return null;
  }

  const handleAspectRatioChange = (value: string | number | null) => {
    onAspectRatioChange(value ? String(value) : undefined);
  };

  const handleImageSizeChange = (value: string | number | null) => {
    onImageSizeChange((value ? String(value) : undefined) as ImageSizeKey | undefined);
  };

  const handleImageProfileChange = (value: string | number | null) => {
    onImageProfileChange((value ? String(value) : undefined) as "speed" | "quality" | undefined);
  };

  return (
    <>
      <div
        data-testid="image-config-row"
        {...stylex.props(messageInputStyles.imageConfigRow)}
      >
        {imageProfiles.length > 0 && (
          <Select
            selectedKey={imageProfileKey || ""}
            onSelectionChange={(key) =>
              handleImageProfileChange(key == null ? "" : String(key))
            }
            {...stylex.props(messageInputStyles.imageConfigRowSelect)}
          >
            <SelectItem
              id=""
              textValue={
                defaultImageProfileKey === "speed"
                  ? t("imageProfileDefaultSpeedShort", "速度优先")
                  : defaultImageProfileKey === "quality"
                    ? t("imageProfileDefaultQualityShort", "质量优先")
                    : t("imageProfileDefaultShort", "默认模式")
              }
            >
              {defaultImageProfileKey === "speed"
                ? t("imageProfileDefaultSpeedShort", "速度优先")
                : defaultImageProfileKey === "quality"
                  ? t("imageProfileDefaultQualityShort", "质量优先")
                  : t("imageProfileDefaultShort", "默认模式")}
            </SelectItem>
            {imageProfiles.map((profile) => (
              <SelectItem
                key={profile.key}
                id={profile.key}
                textValue={profile.label}
              >
                {profile.label}
              </SelectItem>
            ))}
          </Select>
        )}

        {supportedAspectRatios.length > 0 && (
          <Select
            selectedKey={aspectRatio || ""}
            onSelectionChange={(key) =>
              handleAspectRatioChange(key == null ? "" : String(key))
            }
            {...stylex.props(messageInputStyles.imageConfigRowSelect)}
          >
            <SelectItem id="" textValue={t("imageAspectDefaultShort", "比例: 自动")}>
              {t("imageAspectDefaultShort", "比例: 自动")}
            </SelectItem>
            {supportedAspectRatios.map((ratio) => (
              <SelectItem key={ratio} id={ratio} textValue={ratio}>
                {ratio}
              </SelectItem>
            ))}
          </Select>
        )}

        {supportedImageSizes.length > 0 && (
          <Select
            selectedKey={imageSize || ""}
            onSelectionChange={(key) =>
              handleImageSizeChange(key == null ? "" : String(key))
            }
            {...stylex.props(messageInputStyles.imageConfigRowSelect)}
          >
            <SelectItem id="" textValue={t("imageSizeDefaultShort", "清晰度: 自动")}>
              {t("imageSizeDefaultShort", "清晰度: 自动")}
            </SelectItem>
            {supportedImageSizes.map((sz) => (
              <SelectItem key={sz} id={sz} textValue={sz}>
                {sz}
              </SelectItem>
            ))}
          </Select>
        )}

        {(typeof pricePerImage === "number" || waitHint) && (
          <span
            className="image-config-row__price"
            style={{ marginLeft: "auto", fontSize: 12, opacity: 0.72, whiteSpace: "nowrap" }}
          >
            {typeof pricePerImage === "number"
              ? `~${pricePerImage.toFixed(2)} ${t("imagePriceShortUnit", "积分/张")}`
              : ""}
            {typeof pricePerImage === "number" && waitHint ? " · " : ""}
            {waitHint ? waitHint.replace(/^通常需要\s*/, "") : ""}
          </span>
        )}
      </div>
    </>
  );
};

export default ImageConfigRow;
