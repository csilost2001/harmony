import { ChangesHost } from "./editing/ChangesHost";
import { useState, type ReactNode } from "react";
import { HeaderMenu } from "./HeaderMenu";
import { WorkspaceIndicator } from "./workspace/WorkspaceIndicator";
import { HeaderMoreMenu } from "./common/HeaderMoreMenu";
import { QuickOpen } from "./quick-open/QuickOpen";
import { ReferenceNavigator } from "./common/ReferenceNavigator";
import { EditorFind } from "./common/EditorFind";
import { RegionNavigator } from "./common/RegionNavigator";
import { ShortcutHelp } from "./help/ShortcutHelp";
import { ConnectionStatus } from "./common/ConnectionStatus";
import { ToastHost } from "./common/ToastHost";
import { LiveAnnouncer } from "./common/LiveAnnouncer";
import { FocusTooltips } from "./common/FocusTooltips";
import { UserNameButton } from "./common/UserNameButton";
import { NotificationHistory } from "./common/NotificationHistory";
import { DisplaySettings } from "./common/DisplaySettings";
import { FavoritesMenu } from "./common/FavoritesMenu";
import { DesignHistoryPanel } from "./history/DesignHistoryPanel";
import { ReviewPanel } from "./operations/ReviewPanel";
import { UpdateNotice } from "./operations/UpdateNotice";
import { ReplaceDialog } from "./replace/ReplaceDialog";
import { TourHost } from "./help/Tour";
import "../styles/commonHeader.css";

interface Props {
  notification?: ReactNode;
}

export function CommonHeader({ notification }: Props) {
  // いま開いている設計の、未解決のコメントの数 (「その他」に出す)
  const [reviewOpenCount, setReviewOpenCount] = useState(0);
  return (
    <header className="common-header">
      <div className="common-header-left">
        <HeaderMenu />
        <i className="bi bi-palette2 common-header-logo" />
        <span className="common-header-title">Harnize Harmony</span>
        <WorkspaceIndicator />
      </div>
      <div className="common-header-center">
        <ConnectionStatus />
        {notification}
      </div>
      {/* 帯の右は、どの画面でも「検索・お気に入り・通知・利用者・その他」の並び (#1763)。
          レビュー・あゆみ・ショートカット一覧・配色・表示の設定・AI の接続は「その他」の中 (パネルは下の部品が持ち、合図で開く) */}
      <div className="common-header-right">
        <QuickOpen />
        <FavoritesMenu />
        <NotificationHistory />
        <UserNameButton />
        <span className="common-header-more-wrap">
          <ReviewPanel showButton={false} onOpenCountChange={setReviewOpenCount} />
          <DesignHistoryPanel showButton={false} />
          <ShortcutHelp showButton={false} />
          <DisplaySettings showButton={false} />
          <HeaderMoreMenu reviewOpenCount={reviewOpenCount} />
        </span>
      </div>
      <ReferenceNavigator />
      <EditorFind />
      <RegionNavigator />
      <ReplaceDialog />
      <TourHost />
      <UpdateNotice />
      <ToastHost inHeader />
      <LiveAnnouncer />
      <FocusTooltips />
      <ChangesHost />
    </header>
  );
}
