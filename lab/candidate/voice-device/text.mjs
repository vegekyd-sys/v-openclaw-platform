const privateText=/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\b(?:(?:sk|pk|ghp|gho|ghs|xox[baprs]|cli|ou|oc)[_-]|AKIA|LTAI)[\w-]{18,}\b)|\bbearer\s+[a-z\d+./_=-]{10,}|(?:password|api[_-]?key|access[_-]?token|client[_-]?secret|密码|密钥)["']?\s*[=:：]\s*["']?[a-z\d+./_-]{8,}|(?:https?:\/\/)[^/\s:@]+:[^/\s@]+@/iu;
export function summary(s) {
  return typeof s==='string'&&!privateText.test(s) ? s.replace(/[\s\p{Cf}]+/gu,' ').trim().slice(0,240) : '';
}
