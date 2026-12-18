#!/usr/bin/env bash
# Offline sanity check of .github/workflows/*.yml: YAML parses (Ruby Psych, no new deps), every workflow has
# permissions + concurrency, every `run:` block passes `bash -n`. Uses actionlint too when it is installed.
# Usage: scripts/ops/web-lint-workflows.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
command -v ruby >/dev/null || { echo "ruby not found (needed for the YAML parser)" >&2; exit 1; }
ruby -ryaml -e '
  bad = 0
  Dir[".github/workflows/*.yml"].sort.each do |f|
    d = YAML.load_file(f)
    %w[permissions concurrency jobs].each { |k| (puts "#{f}: missing #{k}"; bad += 1) unless d[k] }
    d["jobs"].each do |jn, j|
      (j["steps"] || []).each_with_index do |s, i|
        next unless s["run"]
        src = s["run"].gsub(/\$\{\{.*?\}\}/m, "X")
        IO.popen(["bash", "-n"], "r+", err: [:child, :out]) { |io| io.write(src); io.close_write; out = io.read
          unless $?.nil? || out.empty? then puts "#{f} #{jn} step #{i + 1}: #{out}"; bad += 1 end }
        (puts "#{f} #{jn} step #{i + 1}: bash -n failed"; bad += 1) unless $?.success?
      end
    end
    puts "ok  #{f}"
  end
  exit(bad.zero? ? 0 : 1)
'
if command -v actionlint >/dev/null; then actionlint; else echo "actionlint not installed: skipped (YAML + bash -n only)"; fi
