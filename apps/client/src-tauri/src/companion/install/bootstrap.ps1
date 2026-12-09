$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
$v=@VERSION@;$h=@SHA256@;$n=@BYTES@;$u=@URL@
function J($o){$o|ConvertTo-Json -Compress -Depth 3}
function S($s){J ([ordered]@{schemaVersion=1;event='stage';stage=$s})}
function F($c,$k,$d){if($f){$f.Dispose()};Remove-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue
J ([ordered]@{schemaVersion=1;event='result';action='update';outcome='failed';exitCode=$c;error=[ordered]@{kind=$k;detail=$d}});exit $c}
trap{F 1 'internal' $null}
$t=Join-Path ([IO.Path]::GetTempPath()) ('lazysh-'+[guid]::NewGuid().ToString('N')+'.exe')
S 'downloading'
try{
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$q=[Net.HttpWebRequest]::Create($u);$q.Timeout=60000;$q.ReadWriteTimeout=60000;$q.MaximumAutomaticRedirections=3
$r=$q.GetResponse()
if($r.ResponseUri.Scheme -ne 'https'){F 22 'verificationFailed' 'redirectRefused'}
$s=$r.GetResponseStream();$f=[IO.File]::Open($t,'CreateNew','Write','None');$b=New-Object byte[] 65536;$c=0
while(($k=$s.Read($b,0,65536)) -gt 0){$c+=$k;if($c -gt $n){F 22 'verificationFailed' 'sizeMismatch'};$f.Write($b,0,$k)}
$f.Dispose();$f=$null;$r.Close()
}catch{$k='interrupted';if($_.Exception -is [Net.WebException]){$k=@{NameResolutionFailure='dns';ConnectFailure='connect';Timeout='timeout';SecureChannelFailure='tls';TrustFailure='tls';ProtocolError='http'}[[string]$_.Exception.Status]};F 20 'networkUnavailable' $k}
S 'verifying'
if((Get-Item -LiteralPath $t).Length -ne $n){F 22 'verificationFailed' 'sizeMismatch'}
if((Get-FileHash -LiteralPath $t -Algorithm SHA256).Hash.ToLower() -ne $h){F 22 'verificationFailed' 'digestMismatch'}
$ErrorActionPreference='Continue';$LASTEXITCODE=1
& $t update --json --yes --ensure-managed --version $v --expect-sha256 $h --expect-bytes $n
$c=$LASTEXITCODE
Remove-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue
exit $c
