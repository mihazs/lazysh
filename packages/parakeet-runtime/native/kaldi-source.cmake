# Use the direct endpoint for the same pinned bytes, retaining FetchContent's hash check.
set(kaldi_archive "kaldi-native-fbank-1.22.4.tar.gz")
set(kaldi_old_url "https://github.com/csukuangfj/kaldi-native-fbank/archive/refs/tags/v1.22.4.tar.gz")
set(kaldi_url "https://codeload.github.com/csukuangfj/kaldi-native-fbank/tar.gz/refs/tags/v1.22.4")
set(kaldi_pin "set(kaldi_native_fbank_HASH \"SHA256=257fea639585ca6ee00860493bb9d7ab32488b8a5407ffe434c1f361ea545fae\")")
set(kaldi_download [[URL_HASH          ${kaldi_native_fbank_HASH}]])
file(READ "${kaldi_recipe}" kaldi_contents)
foreach(anchor IN ITEMS "${kaldi_old_url}" "${kaldi_pin}" "${kaldi_download}")
  string(FIND "${kaldi_contents}" "${anchor}" kaldi_anchor_at)
  if(kaldi_anchor_at EQUAL -1)
    message(FATAL_ERROR "Pinned kaldi-native-fbank download recipe changed")
  endif()
endforeach()
string(REPLACE "${kaldi_old_url}" "${kaldi_url}" kaldi_contents "${kaldi_contents}")
string(REPLACE "${kaldi_download}"
  "DOWNLOAD_NAME \"${kaldi_archive}\"\n    TLS_VERIFY ON\n    ${kaldi_download}"
  kaldi_contents "${kaldi_contents}")
file(WRITE "${kaldi_recipe}" "${kaldi_contents}")
