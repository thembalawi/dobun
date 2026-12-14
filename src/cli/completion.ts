/**
 * `dun completion <shell>`: static scripts that delegate to the hidden
 * `dun __complete` endpoint (cobra pattern — task names, commands and flags
 * come from do.ts and the registry, so generated static lists would always be
 * stale). Every script also completes `bunx dun ...`.
 *
 * Which dun answers: the one on PATH, else the nearest
 * `node_modules/.bin/dun` above the working directory, else none. Never
 * `bunx`: it would download on a Tab press and ignore the project's pinned
 * version.
 */

import { DunError, EXIT } from "~/core/errors";

/** The shells `dun completion` writes a script for. */
export const SHELLS = [
	"bash",
	"zsh",
	"fish",
	"powershell",
] as const;

// `_get_comp_words_by_ref -n :` (bash-completion) keeps `db:reset` one word;
// without bash-completion, COMP_WORDBREAKS splits it and only bare names work.
const BASH = `# dun bash completion — add to ~/.bashrc:
#   eval "$(dun completion bash)"
_dun_complete() {
	local IFS=$'\\n' bin=dun dir=$PWD
	if ! command -v dun >/dev/null 2>&1; then
		bin=
		while [[ -z $bin ]]; do
			if [[ -x $dir/node_modules/.bin/dun ]]; then
				bin=$dir/node_modules/.bin/dun
			elif [[ -z $dir ]]; then
				return 0
			else
				dir=\${dir%/*}
			fi
		done
	fi
	COMPREPLY=($("$bin" __complete -- "$@" 2>/dev/null | cut -f1))
}
_dun_words() {
	if declare -F _get_comp_words_by_ref >/dev/null; then
		_get_comp_words_by_ref -n : cur words cword
	else
		words=("\${COMP_WORDS[@]}")
		cword=$COMP_CWORD
		cur=\${COMP_WORDS[COMP_CWORD]}
	fi
}
_dun() {
	local cur words cword
	_dun_words
	_dun_complete "\${words[@]:1:cword}"
	declare -F __ltrim_colon_completions >/dev/null && __ltrim_colon_completions "$cur"
	return 0
}
# \`bunx dun ...\` completes like \`dun ...\`.
_dun_bunx() {
	local cur words cword
	_dun_words
	if (( cword > 1 )) && [[ \${words[1]} == dun ]]; then
		_dun_complete "\${words[@]:2:cword-1}"
		declare -F __ltrim_colon_completions >/dev/null && __ltrim_colon_completions "$cur"
	fi
	return 0
}
complete -o default -F _dun dun
complete -o default -F _dun_bunx bunx
`;

// Native subscripts (`words[2,CURRENT-1]`), not `${words[@]:1:CURRENT-1}`:
// zsh parses an offset/length that starts with a letter as a history modifier
// (`unrecognized modifier 'C'`). `_describe` splits on `:`, so values escape it.
const ZSH = `# dun zsh completion — add to ~/.zshrc (after oh-my-zsh / compinit):
#   eval "$(dun completion zsh)"
_dun() {
	local -a lines completions cmd
	local line value dir=$PWD
	if (( $+commands[dun] || $+functions[dun] )); then
		cmd=(dun)
	else
		while [[ ! -x $dir/node_modules/.bin/dun ]]; do
			[[ -z $dir ]] && return 1
			dir=\${dir%/*}
		done
		cmd=("$dir/node_modules/.bin/dun")
	fi
	lines=("\${(@f)$("\${cmd[@]}" __complete -- "\${(@)words[2,CURRENT-1]}" "\${words[CURRENT]}" 2>/dev/null)}")
	for line in "\${lines[@]}"; do
		[[ -z $line ]] && continue
		value=\${line%%$'\\t'*}
		completions+=("\${value//:/\\\\:}:\${line#*$'\\t'}")
	done
	(( \${#completions} )) && _describe -t tasks 'dun' completions
}
# \`bunx dun ...\` completes like \`dun ...\`.
_dun_bunx() {
	if (( CURRENT > 2 )) && [[ \${words[2]} == dun ]]; then
		shift words
		(( CURRENT-- ))
		_dun
	else
		_default
	fi
}
compdef _dun dun
compdef _dun_bunx bunx
`;

const FISH = `# dun fish completion — save as ~/.config/fish/completions/dun.fish:
#   dun completion fish > ~/.config/fish/completions/dun.fish
function __dun_complete
	set -l cmd dun
	if not command -q dun; and not functions -q dun
		set cmd
		set -l dir $PWD
		while test -n "$dir"
			if test -x "$dir/node_modules/.bin/dun"
				set cmd "$dir/node_modules/.bin/dun"
				break
			end
			set dir (string replace -r '/[^/]*$' '' -- $dir)
		end
		test -z "$cmd"; and test -x /node_modules/.bin/dun; and set cmd /node_modules/.bin/dun
		test -n "$cmd"; or return 0
	end
	$cmd __complete -- $argv 2>/dev/null
end
function __dun_after_bunx
	set -l words (commandline -opc)
	test (count $words) -ge 2; and contains -- $words[2] dun
end
complete -c dun -f -a "(__dun_complete (commandline -opc)[2..] (commandline -ct))"
complete -c bunx -n __dun_after_bunx -f -a "(__dun_complete (commandline -opc)[3..] (commandline -ct))"
`;

const POWERSHELL = `# dun PowerShell completion — add to $PROFILE:
#   dun completion powershell | Out-String | Invoke-Expression
function global:__DunBin {
	if (Get-Command dun -CommandType Application -ErrorAction SilentlyContinue) { return 'dun' }
	$dir = (Get-Location).ProviderPath
	while ($dir) {
		foreach ($name in 'dun.exe', 'dun.cmd', 'dun') {
			$candidate = Join-Path (Join-Path (Join-Path $dir 'node_modules') '.bin') $name
			if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
		}
		$dir = Split-Path -Parent $dir
	}
	return $null
}
function global:__DunComplete([string[]]$Words, [string]$WordToComplete) {
	$bin = __DunBin
	if (-not $bin) { return }
	# Windows PowerShell drops empty-string args to native commands, so signal
	# "cursor is on a fresh word" with a flag instead of a trailing "".
	$empty = if ($WordToComplete -eq "") { "--empty" } else { $null }
	$lines = & $bin __complete $empty -- @($Words) 2>$null
	$lines | ForEach-Object {
		$parts = $_ -split "\`t", 2
		[System.Management.Automation.CompletionResult]::new($parts[0], $parts[0], 'ParameterValue', $(if ($parts.Length -gt 1 -and $parts[1]) { $parts[1] } else { $parts[0] }))
	}
}
Register-ArgumentCompleter -Native -CommandName dun -ScriptBlock {
	param($wordToComplete, $commandAst, $cursorPosition)
	$words = $commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object { $_.ToString() }
	__DunComplete $words $wordToComplete
}
# \`bunx dun ...\` completes like \`dun ...\`.
Register-ArgumentCompleter -Native -CommandName bunx -ScriptBlock {
	param($wordToComplete, $commandAst, $cursorPosition)
	$elements = $commandAst.CommandElements
	if ($elements.Count -lt 2 -or $elements[1].ToString() -ne 'dun') { return }
	if ($elements.Count -eq 2 -and $wordToComplete -ne "") { return }
	$words = $elements | Select-Object -Skip 2 | ForEach-Object { $_.ToString() }
	__DunComplete $words $wordToComplete
}
`;

const SCRIPTS: Record<string, string> = {
	bash: BASH,
	zsh: ZSH,
	fish: FISH,
	powershell: POWERSHELL,
	pwsh: POWERSHELL,
};

export async function completionCommand(shell: string | undefined): Promise<number> {
	if (shell === undefined) {
		throw new DunError("usage", `Usage: dun completion <${SHELLS.join("|")}>`);
	}
	const script = SCRIPTS[shell.toLowerCase()];
	if (script === undefined) {
		throw new DunError("usage", `Unsupported shell "${shell}". Supported: ${SHELLS.join(", ")}.`);
	}
	process.stdout.write(script);
	return EXIT.ok;
}
