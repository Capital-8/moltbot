import { Show } from "solid-js";
import { registerChatDetailsEnglish } from "../../../i18n/locales/en-chat-details.ts";
import { registerEnglishCatalog, t } from "../../../lib/reactive/i18n.ts";

registerEnglishCatalog(registerChatDetailsEnglish);

export function ChatDetailsMore(props: {
  hidden: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  disabled?: boolean;
  ref?: (button: HTMLButtonElement) => void;
}) {
  return (
    <Show when={props.hidden > 0}>
      <button
        ref={(button) => props.ref?.(button)}
        type="button"
        class="chat-details__more"
        disabled={props.disabled}
        aria-expanded={props.expanded ? "true" : "false"}
        onClick={() => props.onExpandedChange(!props.expanded)}
      >
        {props.expanded
          ? t("chat.sessionDetails.showLess")
          : t("chat.sessionDetails.showMore", { count: String(props.hidden) })}
      </button>
    </Show>
  );
}
