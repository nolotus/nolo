import React from "react";
import { useTranslation } from "app/i18n/react";
import ChatConfigSections from "./chat-config/ChatConfigSections";
import { useChatUiPreferences, useUserPreference, useUserPreferencesActions } from "app/settings/userPreferencesStore";

const ChatConfig: React.FC = () => {
  const { t } = useTranslation();
  const preferences = useUserPreferencesActions();

  const aiRecentContentLimit = useUserPreference((value) => value.aiRecentContentLimit);
  const autoApproveSelfUpdateFields = useUserPreference((value) => value.autoApproveSelfUpdateFields);
  const { showScrollToTopButton, showScrollToBottomButton, showNewFileDiff, showShellTreeOutput } = useChatUiPreferences();

  return (
    <>
      <div className="chat-config-page">
        <h1 className="page-title">{t("chat.title", "对话设置")}</h1>
        <ChatConfigSections
          autoApproveSelfUpdateFields={autoApproveSelfUpdateFields}
          onToggleAutoApproveSelfUpdateField={(field) => {
            const nextFields = autoApproveSelfUpdateFields.includes(field)
              ? autoApproveSelfUpdateFields.filter((item) => item !== field)
              : [...autoApproveSelfUpdateFields, field];
            void preferences.updatePolicy({ autoApproveSelfUpdateFields: nextFields }).catch(console.error);
          }}
          aiRecentContentLimit={aiRecentContentLimit}
          onAiRecentContentLimitChange={(value) =>
            void preferences.updatePolicy({ aiRecentContentLimit: value }).catch(console.error)
          }
          showNewFileDiff={showNewFileDiff}
          onShowNewFileDiffChange={(value) =>
            void preferences.updateChatUi({ showNewFileDiff: value }).catch(() => {})
          }
          showShellTreeOutput={showShellTreeOutput}
          onShowShellTreeOutputChange={(value) =>
            void preferences.updateChatUi({ showShellTreeOutput: value }).catch(() => {})
          }
          showScrollToTopButton={showScrollToTopButton}
          onShowScrollToTopButtonChange={(value) =>
            void preferences.updateChatUi({ showScrollToTopButton: value }).catch(() => {})
          }
          showScrollToBottomButton={showScrollToBottomButton}
          onShowScrollToBottomButtonChange={(value) =>
            void preferences.updateChatUi({ showScrollToBottomButton: value }).catch(() => {})
          }
        />
      </div>
    </>
  );
};


export default ChatConfig;
