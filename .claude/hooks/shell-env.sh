# Claude Code reads $CLAUDE_ENV_FILE before every Bash call. Agents write bash, and in zsh an
# unquoted glob without matches (`grep --include=*.ts`) cancels the whole command: their most
# repeated failure (evals/cases/repo/find-usages.ts).
[ -n "$CLAUDE_ENV_FILE" ] && echo '[ -n "$ZSH_VERSION" ] && setopt no_nomatch sh_word_split' >> "$CLAUDE_ENV_FILE"
exit 0
