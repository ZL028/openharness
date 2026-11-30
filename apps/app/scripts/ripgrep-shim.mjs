// Replaces @vscode/ripgrep in the bundled server: the packaged app ships rg.exe
// in resources/bin and passes its path through OPENHARNESS_RG_PATH.
export const rgPath = process.env.OPENHARNESS_RG_PATH ?? 'rg'
