import { cleanup, effect, signal, untracked, type InputRef } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "./button";
import { Icon, type IconName } from "./icon";
import { Input } from "./input";
import { toast } from "./toast";

/** Fixed-length bullet mask shown while a saved credential is kept behind the field. */
export const SAVED_CREDENTIAL_MASK = "••••••••••••••••••••";

interface CredentialInputProps {
  testID?: string;
  toggleTestID?: string;
  ref?: (node: InputRef) => void;
  value: string;
  placeholder?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  readonly?: boolean;
  autoFocus?: boolean;
  class?: string;
  inputClass?: string;
  leadingIcon?: IconName;
  alwaysShowToggle?: boolean;
  /** A saved credential exists behind this field; an empty draft shows the bullet mask. */
  hasSavedValue?: boolean;
  /** Owner identity; changing it hides any revealed saved value. */
  revealKey?: string;
  /** Lazily reads the saved credential when the user reveals it; never called while masked. */
  readSavedValue?: () => Promise<string | null>;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onSubmit?: () => void;
}

/**
 * Credential field with one shared reveal behavior: a bullet mask while a
 * saved value is kept, plain text only after the eye toggle reads it, and
 * editing the revealed text turns it into the new draft value.
 */
export function CredentialInput(props: CredentialInputProps) {
  const visible = signal(false);
  const revealedValue = signal<string | null>(null);
  let revealSeq = 0;
  let lastRevealKey = "";

  const hide = () => {
    revealSeq += 1;
    visible.set(false);
    revealedValue.set(null);
  };

  effect(() => {
    const key = props.revealKey ?? "";
    if (key !== lastRevealKey) {
      lastRevealKey = key;
      untracked(hide);
    }
  });

  cleanup(() => {
    revealSeq += 1;
  });

  const showingSavedValue = () => visible() && revealedValue() !== null && props.value.length === 0;

  const displayValue = () => (showingSavedValue() ? (revealedValue() ?? "") : props.value);

  const displayPlaceholder = () =>
    props.value.length === 0 && props.hasSavedValue && !showingSavedValue()
      ? SAVED_CREDENTIAL_MASK
      : props.placeholder;

  const canToggleVisibility = () =>
    !props.readonly &&
    (Boolean(props.alwaysShowToggle) ||
      showingSavedValue() ||
      props.value.length > 0 ||
      (props.hasSavedValue && props.readSavedValue !== undefined));

  const shownPlain = () =>
    visible() && (showingSavedValue() || props.value.length > 0 || Boolean(props.alwaysShowToggle));

  const handleChange = (value: string) => {
    if (showingSavedValue() && value !== revealedValue()) {
      // Editing the revealed saved text turns it into a replacement draft.
      revealedValue.set(null);
    }
    props.onChange(value);
  };

  const toggleVisibility = async () => {
    if (showingSavedValue()) {
      hide();
      return;
    }
    if (props.value.length > 0 || (props.alwaysShowToggle && !props.hasSavedValue)) {
      visible.set(!visible());
      return;
    }
    if (!props.readSavedValue) return;
    const seq = ++revealSeq;
    const key = props.revealKey ?? "";
    try {
      const secret = await props.readSavedValue();
      if (seq !== revealSeq || (props.revealKey ?? "") !== key) return;
      if (!secret) {
        toast.error(t("common.savedCredentialUnavailable"));
        return;
      }
      revealedValue.set(secret);
      visible.set(true);
    } catch {
      if (seq !== revealSeq || (props.revealKey ?? "") !== key) return;
      toast.error(t("common.savedCredentialUnavailable"));
    }
  };

  return (
    <Input
      testID={props.testID}
      ref={(node) => props.ref?.(node)}
      value={displayValue()}
      placeholder={displayPlaceholder()}
      accessibilityLabel={props.accessibilityLabel}
      masked={!visible()}
      disabled={props.disabled}
      readonly={props.readonly}
      autoFocus={props.autoFocus}
      leadingIcon={props.leadingIcon}
      class={props.class}
      inputClass={props.inputClass}
      onChange={handleChange}
      onFocus={() => props.onFocus?.()}
      onBlur={() => props.onBlur?.()}
      onSubmit={() => props.onSubmit?.()}
      trailing={
        canToggleVisibility() ? (
          <Button
            testID={props.toggleTestID ?? "toggle-credential-visibility-button"}
            size="icon-sm"
            variant="ghost"
            tooltip={shownPlain() ? t("common.hideCredential") : t("common.showCredential")}
            accessibilityLabel={
              shownPlain() ? t("common.hideCredential") : t("common.showCredential")
            }
            disabled={props.disabled}
            onPress={() => void toggleVisibility()}
          >
            <Icon
              name={shownPlain() ? "mdi:eye-off-outline" : "mdi:eye-outline"}
              tone="muted-foreground"
              class="size-4"
            />
          </Button>
        ) : undefined
      }
    />
  );
}
