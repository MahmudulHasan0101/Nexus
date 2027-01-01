const DEFAULT_RULES = `# Commands that run without asking, in trusted folders only. One per line.
# A line starting with ! always asks if the command contains that text.
#   !notes.txt
#
#   npm test     only exactly this command
#   cat *        "cat" alone or with simple file names and options
#
# "*" never allows quotes, pipes, chaining, paths outside the folder,
# hidden files or secret-looking names. An exact line runs as written.

# Read and list
ls *
dir *
cat *
type *
head *
tail *
wc *
Get-ChildItem *
Get-Content *
Get-Location
pwd
whoami

# Versions
python --version
python3 --version
node --version
npm --version
git --version

# Optional: remove the # to enable. These can run code from the project.
# git status
# npm test
`;
