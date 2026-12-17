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
});
