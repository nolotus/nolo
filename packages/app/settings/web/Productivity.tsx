import React from "react";
import { useTranslation } from "app/i18n/react";
import { getDeleteShortcut } from "app/settings/shortcutUtils";
import Kbd from "render/web/ui/Kbd";

const SettingSection: React.FC<{
  title: string;
  description: string;
  children: React.ReactNode;
}> = ({ title, description, children }) => (
  <section className="setting-section">
    <div className="section-header">
      <h2 className="section-title">{title}</h2>
      <p className="section-description">{description}</p>
    </div>
    <div className="section-content">{children}</div>
  </section>
);

const Productivity: React.FC = () => {
  const { t } = useTranslation();

  return (
    <>
      <div className="productivity-page">
        <h1 className="page-title">
          {t("settings.productivity.title", "效率设置")}
        </h1>

        {/* 键盘快捷键 */}
        <SettingSection
          title={t("settings.productivity.shortcuts.title", "键盘快捷键")}
          description={t(
            "settings.productivity.shortcuts.description",
            "查看常用操作的键盘快捷键。"
          )}
        >
          <ul className="shortcut-list">
            <li className="shortcut-item">
              <span className="shortcut-action">
                {t("toggleSidebar", "切换侧边栏")}
              </span>
              <Kbd shortcut="mod+b" />
            </li>

            <li className="shortcut-item">
              <span className="shortcut-action">
                {t("settings.productivity.shortcuts.sendMessage", "发送消息")}
              </span>
              <Kbd shortcut="mod+enter" />
            </li>

            <li className="shortcut-item">
              <span className="shortcut-action">
                {t("settings.productivity.shortcuts.newChat", "新建对话")}
              </span>
              <Kbd shortcut="mod+n" />
            </li>

            <li className="shortcut-item">
              <span className="shortcut-action">
                {t("settings.productivity.shortcuts.deleteDialog", "删除当前会话")}
              </span>
              <Kbd shortcut={getDeleteShortcut()} />
            </li>
          </ul>
        </SettingSection>
      </div>
    </>
  );
};

export default Productivity;
