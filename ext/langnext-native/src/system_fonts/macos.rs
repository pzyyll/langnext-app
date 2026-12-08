//! CoreText: the font families the system has enabled.

use objc2_core_foundation::{CFArray, CFString};
use objc2_core_text::CTFontManagerCopyAvailableFontFamilyNames;

/// Every enabled family, in its localized name, sorted and without duplicates.
pub(super) fn families() -> Vec<String> {
    // SAFETY: CoreText returns a +1 array of CFStrings that stays alive while `names` borrows it,
    // and each element of that array is a CFString.
    let mut names: Vec<String> = unsafe {
        let families = CTFontManagerCopyAvailableFontFamilyNames();
        let families: &CFArray<CFString> = families.cast_unchecked();
        families.iter().map(|family| family.to_string()).collect()
    };
    names.sort();
    names.dedup();
    names
}
