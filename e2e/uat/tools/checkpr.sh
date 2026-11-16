# usage: checkpr.sh <PR>
cd ~/development/orbit && git fetch -q origin
read O R M <<<$(gh pr view $1 --json headRefOid,headRefName,mergeable -q '"\(.headRefOid) \(.headRefName) \(.mergeable)"')
echo "$O $R $M"; echo "tree=$(git rev-parse $O^{tree})"
k=$(echo $R | sed 's#feat/##')
f=$(ls -t .claude/runtime/issues/archive/feat-$k-*.json 2>/dev/null | grep -v review | head -1)
[ -z "$f" ] && f=.claude/runtime/issues/feat-$k.json
echo "state=$f"; python3 -c "import json;d=json.load(open('$f'));print('gate',d['gate'].get('level'),d['gate'].get('tree'));print('review',d['review'].get('tree'))"
L=$(ls -t .claude/runtime/gate/feat-$k-full*.log | head -1); head -1 $L; grep -E '^## exit|^# fail' $L | tr '\n' ' '; echo
echo "not ok: $(grep -c '^not ok' $L)"
echo "-assert $(git diff origin/main...$O -- test | grep -cE '^-\s*assert') +assert $(git diff origin/main...$O -- test | grep -cE '^\+\s*assert')"
gh pr view $1 --json body -q .body | grep -E '^Closes'
