function sync_repos --description 'Pull main/master repos, reinstall deps on lockfile change'
    bun run --cwd ~/dotfiles sync-repos $argv
end
