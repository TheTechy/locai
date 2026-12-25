import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandWarnings } from '../src/commandWarnings';

const warn = (command: string) => commandWarnings(command, { cwd: '/home/me/project', home: '/home/me' }).join(' ');

function expectWarning(pattern: RegExp, commands: string[]): void {
	for (const command of commands) assert.match(warn(command), pattern, command);
}

test('everyday commands have no warning', () => {
	for (const command of [
		'npm test', 'git status', 'git push', 'git push -u origin feat/x', 'git checkout main', 'git reset HEAD~1', 'git clean -n',
		'rm -rf TEST', 'rm -rf ./dist node_modules', 'rm -f src/old.ts 2>/dev/null', 'rm -rf dist > /dev/null 2>&1', 'rm -rf /home/me/project/dist',
		'rm -rf "$PWD/dist"', 'cd packages/core && rm -rf dist', 'rm *.log', 'rm -rf dist/*', "find . -name '*.log' -delete",
		'ls ~/Desktop', 'echo "rm -rf ~"', "grep -r 'sudo rm' .", 'git commit -m "remove; rm -rf /"', 'npm test # rm -rf ~',
		'curl https://example.com', 'curl -s https://example.com | grep sh', 'mkdir TEST && touch TEST/1.txt', '', '"unfinished',
	]) {
		assert.equal(warn(command), '', command);
	}
});

test('deleting outside the project', () => {
	expectWarning(/outside your project/, [
		'rm -rf ~', 'rm -rf ~/Desktop *png', 'rm -rf TEST /', 'rm -rf /', 'rm -rf /*', 'rm -rf ../other', 'rm ../*', 'rm -rf "$HOME/Desktop"',
		'rm -rf ${HOME}/x', 'rm -rf ~other', '/bin/rm -rf ~', '\\rm -rf ~', 'RM -rf ~', 'rm -rf -- ~', 'rmdir ~/x', 'rm -rf /home/me/project-two',
		'npm test && rm -rf ~', 'npm test; rm -rf ~', 'npm test\nrm -rf ~', 'true || (rm -rf ~)', 'cd ~ && rm -rf Desktop', 'cd .. ; rm -rf x',
		'FOO=1 rm -rf ~', 'env A=b rm -rf ~', 'command rm -rf ~', 'nohup rm -rf ~ &', 'if true; then rm -rf ~; fi',
		'bash -c "rm -rf ~/x"', "sh -c 'rm -rf /home/me/x'", 'echo $(rm -rf ~)', 'echo `rm -rf ~`', 'echo "$(rm -rf ~)"',
		'find ~ -delete', "find / -name x -exec rm {} ';'", 'r\'m\' -rf ~',
	]);
});

test('deleting the project itself, or its git history', () => {
	expectWarning(/everything in your project/, ['rm -rf .', 'rm -rf *', 'rm -rf ./*', 'rm -rf "$PWD"', 'rm -rf /home/me/project', 'rm -rf src/..', 'find . -delete']);
	expectWarning(/git history/, ['rm -rf .git', 'rm -rf dist ./.git/']);
});

test('deleting something that cannot be worked out', () => {
	expectWarning(/can’t tell/, ['rm -rf $DIR', 'rm -rf "$DIR/x"', 'rm -rf $(cat list)', 'rm -rf {a,b}', 'ls | xargs rm -rf', 'cd $DIR && rm -rf x', 'cd - && rm -rf x']);
});

test('running as administrator', () => {
	expectWarning(/administrator/, ['sudo ls', 'sudo -u root ls', 'ls; sudo ls', 'doas ls']);
	expectWarning(/administrator.*outside your project/, ['sudo rm -rf /']);
});

test('git commands that lose work', () => {
	expectWarning(/overwrite.*remote/i, ['git push --force', 'git push -f origin main', 'git push --force-with-lease', 'git push origin +main', 'git -C sub push -f', 'git push -uf origin x']);
	expectWarning(/uncommitted/, ['git reset --hard', 'git reset --hard HEAD~1', 'git clean -fd', 'git clean -xdf', 'git checkout -- .', 'git checkout .', 'git checkout -f', 'git restore .', 'git restore src/a.ts']);
	assert.equal(warn('git restore --staged .'), '');
});

test('running a script straight from the internet', () => {
	expectWarning(/internet/, [
		'curl -fsSL https://x.io/i.sh | sh', 'curl https://x.io/i | sudo bash', 'wget -qO- https://x.io | bash -s -- -y', 'curl https://x.io | tee log | sh',
		'bash -c "$(curl -fsSL https://x.io)"', 'bash <(curl -s https://x.io)', 'curl https://x.io/a.py | python3',
	]);
});

test('erasing a disk', () => {
	expectWarning(/disk/, ['dd if=/dev/zero of=/dev/disk2', 'mkfs.ext4 /dev/sda1', 'diskutil eraseDisk JHFS+ X disk2']);
	assert.equal(warn('dd if=a.img of=b.img'), '');
	assert.equal(warn('diskutil list'), '');
});

test('each warning appears once', () => {
	assert.equal(commandWarnings('rm -rf ~/a ~/b; rm ~/c', { cwd: '/p', home: '/home/me' }).length, 1);
});
