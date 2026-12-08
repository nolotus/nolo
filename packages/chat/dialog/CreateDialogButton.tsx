import * as stylex from "@stylexjs/stylex";
import { MessageCirclePlus as LuMessageCirclePlus } from "lucide-react";
import { useCreateDialog } from "./useCreateDialog";
import { Tooltip } from "render/web/ui/Tooltip";
import { useTranslation } from "app-contracts/i18n/react";
import { createDialogButtonStyles } from "./createDialogButton.styles";

const Spinner = () => (
  <div {...stylex.props(createDialogButtonStyles.spinner)} aria-hidden="true" />
);

const CreateDialogButton = ({ dialogConfig }: { dialogConfig: any }) => {
  const { isLoading, createNewDialog } = useCreateDialog();
  const { t } = useTranslation("chat");
  const handleCreateClick = () => {
    createNewDialog({
      agentMode: dialogConfig.agentMode,
      agents: dialogConfig.agentKeys,
    });
  };

  return (
    <Tooltip content={t("newchat")} placement="bottom">
      <button
        type="button"
        onClick={handleCreateClick}
        disabled={isLoading}
        {...stylex.props(createDialogButtonStyles.button)}
        aria-label={t("newchat")}
      >
        {isLoading ? (
          <Spinner />
        ) : (
          <LuMessageCirclePlus size={16} aria-hidden="true" />
        )}
      </button>
    </Tooltip>
  );
};

export default CreateDialogButton;
