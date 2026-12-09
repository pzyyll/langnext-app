import { startApp } from "../startup";

// The production startup path with no built-in feature modules: a test opens
// this entry to prove that removing Wordbook from the list removes its startup
// work, its settings section, and its Quick Translate actions.
startApp([]);
