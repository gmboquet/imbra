import { grantedPaths, permissionRequest } from "../dropped-files.js";
import { t } from "../i18n.js";
import { install } from "./core.js";

/*
 * Asking for, and granting, access to a folder on this machine.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    askFolderAccess(names: readonly string[], use: "attach" | "index"): void;
    closeFolderAccess(): void;
    grantFolder(folder: string): Promise<void>;
    bindFolderAccess(): void;
  }
}

install({
  /**
   * Ask which folder a pathless drop came out of, and take that as the grant.
   *
   * There is no way to recover the location from the drop itself — a browser withholds it on purpose —
   * so the only path forward is for somebody to say where the file lives. On the desktop that is the
   * ordinary system folder chooser, which is a real permission gesture: the person picks the folder,
   * the host returns its path, and this window can read inside it. In a browser there is no chooser,
   * so the same dialog takes a typed path; the question and the outcome are identical either way.
   *
   * `use` is what the drop meant, which depends on where it landed rather than on anything the person
   * has to be asked twice: onto a message, the file is being attached to it; onto the Knowledge panel,
   * it is being added to the store.
   */
  askFolderAccess(names: readonly string[], use: "attach" | "index"): void {
    const dialog = this.root.querySelector<HTMLElement>("#folder-access");
    const field = this.root.querySelector<HTMLInputElement>("#folder-access-path");
    if (!dialog || !field) {
      // A host document without the dialog must still say something, or the drop vanishes in silence.
      this.announce(
        `This window cannot see where ${names[0] ?? "that file"} came from. Add its folder under Knowledge instead.`,
        true,
      );
      return;
    }

    this.pendingDrop = { names: [...names], use };
    // Kept only if it is something to come back to; a drop or a poll can leave focus on the body.
    const opener = document.activeElement as HTMLElement | null;
    if (opener !== null && opener !== document.body && !dialog.contains(opener)) this.folderAccessOpener = opener;
    const asked = permissionRequest(names);
    const heading = this.root.querySelector<HTMLElement>("#folder-access-heading");
    if (heading) heading.textContent = asked.heading;
    const detail = this.root.querySelector<HTMLElement>("#folder-access-detail");
    if (detail) detail.textContent = asked.detail;
    const report = this.root.querySelector<HTMLElement>("#folder-access-report");
    if (report) {
      report.textContent = "";
      report.classList.remove("report-error");
    }
    dialog.hidden = false;

    /*
     * Whatever was granted last time is left in the field on purpose.
     *
     * Files arrive in batches from the same folder — a second picture out of Downloads is the ordinary
     * next drop — and clearing it would mean typing the same absolute path again in a browser, which is
     * the friction this dialog exists to remove. The file being asked about is named in the heading
     * directly above, so the pairing is on screen before anything is granted.
     */

    // The chooser where there is one, since that is the whole answer in one press; the field otherwise,
    // because in a browser typing the path is the only way through and focus should already be in it.
    const browse = this.root.querySelector<HTMLButtonElement>("#folder-access-browse");
    if (browse && browse.hidden !== true) browse.focus();
    else field.focus();
  },

  /** Put the question away, whether it was answered or abandoned, and leave nothing pending behind it. */
  closeFolderAccess(): void {
    this.pendingDrop = null;
    const dialog = this.root.querySelector<HTMLElement>("#folder-access");
    const wasOpen = dialog !== null && !dialog.hidden;
    if (dialog) dialog.hidden = true;
    /*
     * Back where the question interrupted, or to the composer the files were meant for.
     *
     * Closing left focus on the page body, so the next Tab started from "Skip to workbench" at the top
     * of the page for somebody who had pressed Add files halfway down it.
     */
    if (!wasOpen) return;
    const opener = this.folderAccessOpener ?? null;
    this.folderAccessOpener = null;
    const back = opener !== null && opener.isConnected !== false ? opener
      : this.root.querySelector<HTMLElement>("#messenger-input");
    back?.focus();
  },

  /**
   * Take the granted folder and do what the drop meant.
   *
   * Only the files that were dropped are read, not everything the folder holds. The grant is what makes
   * their paths knowable; it is not an instruction to index a Downloads folder with four thousand
   * things in it because somebody dragged one picture out of it.
   */
  async grantFolder(folder: string): Promise<void> {
    const pending = this.pendingDrop;
    if (!pending) return;
    const paths = grantedPaths(folder, pending.names);
    if (paths.length === 0) {
      const report = this.root.querySelector<HTMLElement>("#folder-access-report");
      if (report) {
        report.classList.add("report-error");
        report.textContent = t("app.nameAFolderOnThis");
      }
      this.root.querySelector<HTMLInputElement>("#folder-access-path")?.focus();
      return;
    }

    this.closeFolderAccess();
    if (pending.use === "index") {
      const field = this.root.querySelector<HTMLInputElement>("#folder-path");
      if (field) field.value = paths[0] ?? "";
      await this.indexDropped(paths);
      return;
    }
    await this.attachDropped(paths);
  },

  /**
   * Wire the folder question once, at startup.
   *
   * The chooser button is revealed only where the host actually offers one, on the same argument as
   * "Choose a folder…" on the Knowledge panel: a browser cannot open a system dialog, and a button that
   * does nothing is worse than no button.
   */
  bindFolderAccess(): void {
    const dialog = this.root.querySelector<HTMLElement>("#folder-access");
    const field = this.root.querySelector<HTMLInputElement>("#folder-access-path");
    const grant = this.root.querySelector<HTMLButtonElement>("#folder-access-grant");
    const cancel = this.root.querySelector<HTMLButtonElement>("#folder-access-cancel");
    if (!dialog || !field || !grant || !cancel) return;

    const browse = this.root.querySelector<HTMLButtonElement>("#folder-access-browse");
    const invoke = (globalThis as { __TAURI__?: { core?: { invoke?: unknown } } }).__TAURI__?.core
      ?.invoke as ((cmd: string) => Promise<unknown>) | undefined;
    if (browse && typeof invoke === "function") {
      browse.hidden = false;
      browse.addEventListener("click", () => {
        void invoke("select_folder").then((picked) => {
          // `null` is the person closing the chooser, which is a cancelled grant rather than an error:
          // the question stays open so they can pick again or type instead.
          if (typeof picked === "string" && picked !== "") {
            field.value = picked;
            void this.grantFolder(picked);
          }
        });
      });
    }

    grant.addEventListener("click", () => void this.grantFolder(field.value));
    field.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter") void this.grantFolder(field.value);
    });
    cancel.addEventListener("click", () => this.closeFolderAccess());
    // Escape from anywhere inside, and a click on the backdrop rather than the card. A modal with no way
    // out but one small button is a trap, and this one interrupts somebody mid-drag.
    dialog.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      if (key.key === "Escape") {
        this.closeFolderAccess();
        return;
      }
      /*
       * Tab stays inside while the question is open.
       *
       * The dialog says `aria-modal="true"`, and Tab from Cancel went on to "Skip to workbench", the
       * search box and the chat behind the overlay — controls a sighted keyboard user could reach but not
       * see, while the question they had to answer sat on top.
       */
      if (key.key !== "Tab") return;
      const inside = [...dialog.querySelectorAll<HTMLElement>("button, input, select, textarea, [href], [tabindex]")]
        .filter((control) => !control.hidden && !(control as HTMLButtonElement).disabled && control.tabIndex !== -1);
      if (inside.length === 0) return;
      const first = inside[0]!;
      const last = inside[inside.length - 1]!;
      const at = document.activeElement;
      if (key.shiftKey && (at === first || !dialog.contains(at))) {
        key.preventDefault();
        last.focus();
      } else if (!key.shiftKey && (at === last || !dialog.contains(at))) {
        key.preventDefault();
        first.focus();
      }
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) this.closeFolderAccess();
    });
  },
});
