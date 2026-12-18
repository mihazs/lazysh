import {describe, expect, it} from 'vitest';
import {shellChanges} from './shellChanges';

const paths = (command: string) => shellChanges(command).map(change => change.path);

describe('shellChanges', () => {
  it('reads redirects, tee and touch, but not descriptor copies or devices', () => {
    expect(paths('echo hi > a.txt && echo more >> "dir/b c.txt"')).toEqual(['a.txt', 'dir/b c.txt']);
    expect(paths('make 2>&1 | tee build.log')).toEqual(['build.log']);
    expect(paths('cargo test 2>err.log >/dev/null')).toEqual(['err.log']);
    expect(paths('touch one two')).toEqual(['one', 'two']);
  });
  it('marks removed and moved-away files as gone, and a copy by its destination only', () => {
    expect(shellChanges('rm -rf -- old.txt && mv a.txt b.txt && cp src.txt copy.txt')).toEqual([
      {path: 'old.txt', gone: true}, {path: 'a.txt', gone: true}, {path: 'b.txt', gone: false}, {path: 'copy.txt', gone: false}]);
  });
  it('treats sed as an edit only with -i, skipping the script unless -e or -f gives it', () => {
    expect(paths("sed -i 's/a/b/' x.ts y.ts")).toEqual(['x.ts', 'y.ts']);
    expect(paths("sed -i.bak -e 's/a/b/' -e 's/c/d/' x.ts")).toEqual(['x.ts']);
    expect(paths("sed -n 's/a/b/p' x.ts")).toEqual([]);
  });
  it('drops anything the shell would expand or that no longer names the agent folder', () => {
    expect(paths('rm *.log $HOME/x ~/y "$f" `ls`')).toEqual([]);
    expect(paths("rm '*.log'")).toEqual(['*.log']);
    expect(paths('cd sub && echo x > a.txt && echo y > /abs/b.txt')).toEqual(['/abs/b.txt']);
    expect(paths('cp -t dir a b')).toEqual([]);
  });
  it('ignores read-only commands and a heredoc body', () => {
    expect(paths('git status && cat a.txt | grep x && ls -la')).toEqual([]);
    expect(paths("cat > notes.md <<'EOF'\nrm victim.txt\nEOF")).toEqual(['notes.md']);
    expect(paths('echo "unterminated > a.txt')).toEqual([]);
  });
  it('reads perl -i like sed -i, skipping the -e script and ignoring modules and plain runs', () => {
    expect(paths("perl -pi -e 's/a/b/' x.ts y.ts")).toEqual(['x.ts', 'y.ts']);
    expect(paths("perl -i.bak -pe 's/a/b/' x.ts")).toEqual(['x.ts']);
    expect(paths("perl -Mstrict -ne 'print' x.ts")).toEqual([]);
  });
  it('reads the command inside sh -c, and the operands an xargs or find -exec command writes itself', () => {
    expect(paths(`bash -c 'echo hi > out.txt && rm old.txt'`)).toEqual(['out.txt', 'old.txt']);
    expect(shellChanges(`sh -lc "rm gone.txt"`)).toEqual([{path: 'gone.txt', gone: true}]);
    expect(paths(`sh -c "echo $HOME > a.txt"`)).toEqual([]);
    expect(paths('git ls-files | xargs -n 1 -I{} sed -i s/a/b/ {}')).toEqual([]);
    expect(paths('echo a b | xargs -0 touch -- marker.txt')).toEqual(['marker.txt']);
    expect(paths('find . -name "*.js" -exec rm {} \\;')).toEqual([]);
    expect(paths('find src -type f -exec cp {} backup.txt \\; && find . -exec touch stamp +')).toEqual(['backup.txt', 'stamp']);
  });
  it('lists the files of a git apply heredoc patch, a deletion as gone, and none for a dry run or a patch file', () => {
    const patch = "git apply <<'EOF'\ndiff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\n--- a/old.ts\n+++ /dev/null\nEOF";
    expect(shellChanges(patch)).toEqual([{path: 'a.ts', gone: false}, {path: 'old.ts', gone: true}]);
    expect(paths(patch.replace('git apply', 'git apply --check'))).toEqual([]);
    expect(paths('git apply fix.patch')).toEqual([]);
  });
});
