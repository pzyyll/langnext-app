# Changelog

## [0.5.0](https://github.com/pzyyll/langnext-app/compare/v0.4.0...v0.5.0) (2026-12-20)


### Features

* **ai-document:** add native source handles for text extraction ([5e9a85b](https://github.com/pzyyll/langnext-app/commit/5e9a85bcfbc139c7a6746d4420a0346b686c0b55))
* **ai-document:** compile Typst, assemble mixed PDF pages and offer optional OCR ([75953f5](https://github.com/pzyyll/langnext-app/commit/75953f5d884c0e943d42cf18c79f62e1c2c7e09c))
* **ai-document:** guard paths, honor cancellation and persist recoverable tasks ([78ae9eb](https://github.com/pzyyll/langnext-app/commit/78ae9eb21d02d2dd40c87c555998103bcd31423e))
* **ai-document:** inspect and edit Office documents through immutable drafts ([61ec339](https://github.com/pzyyll/langnext-app/commit/61ec339e01e38a1dc56cca4b68e77b50eb498d6d))
* **ai-document:** inspect, edit and validate Markdown, workspace files and progress ([e67256b](https://github.com/pzyyll/langnext-app/commit/e67256bf8e1933a2ecc1cb3921c58f97cf60eb01))
* **ai-document:** inspect, render and overlay PDF pages ([21d8f08](https://github.com/pzyyll/langnext-app/commit/21d8f081707a7694ce6b28923d8e219ba05b3ea1))
* **ai-document:** run translated TXT jobs through a scoped agent ([8e20b75](https://github.com/pzyyll/langnext-app/commit/8e20b759a5241e0b70909c4202ac2dccd0c56236))
* **backup:** remove sync passwords for local and cloud backups ([e0e5119](https://github.com/pzyyll/langnext-app/commit/e0e511901e0bacadae68a78eb0473e8eabd747bd))
* **configuration:** assemble a validated portable snapshot ([85c8b3f](https://github.com/pzyyll/langnext-app/commit/85c8b3fb8a65fb830afcb4d38e7fbd79c471cdb0))
* **configuration:** build local storage writes preserving excluded fields ([d3abf4e](https://github.com/pzyyll/langnext-app/commit/d3abf4eb29286170a2047f8aff553b0218fc6ab1))
* **configuration:** define a strict portable payload ([11c4464](https://github.com/pzyyll/langnext-app/commit/11c446459a417f2a077c0f5be2e218be00a123c5))
* **configuration:** detect reads overlapping configuration writes ([28dabf4](https://github.com/pzyyll/langnext-app/commit/28dabf4a2a2741d47435219d7670c4f495e4e0c8))
* **configuration:** export and inspect local configuration files ([09f6981](https://github.com/pzyyll/langnext-app/commit/09f6981ae3fbf1aa595c52b2c012ab1a908fc215))
* **configuration:** guard and stage approved replacements through the recovery journal ([7233bb7](https://github.com/pzyyll/langnext-app/commit/7233bb73d0d1dd5766d4f5cf13dbea319d9df0fb))
* **configuration:** make credential transfer explicit and owner-bound ([dfb213a](https://github.com/pzyyll/langnext-app/commit/dfb213af6911330767467d35a9906ad69d409138))
* **configuration:** preview replacements and restore credential-free presets ([7035066](https://github.com/pzyyll/langnext-app/commit/7035066cfe892c53b2d81868c0c5cf69834a5d73))
* **configuration:** project capability channels by type ([349d9b5](https://github.com/pzyyll/langnext-app/commit/349d9b53953e1716aa50d4fe1706a7675e695606))
* **configuration:** read saved general settings strictly ([5a0b28d](https://github.com/pzyyll/langnext-app/commit/5a0b28daaffa7c3df65665c8ef0a6cb19221a5bc))
* **configuration:** reconstruct model records around preserved local metadata ([5fd3b51](https://github.com/pzyyll/langnext-app/commit/5fd3b51164f3a44c2f92f909e81c2b8eb2e73e59))
* **configuration:** split portable translation preferences by field ([2e36830](https://github.com/pzyyll/langnext-app/commit/2e368309d44793fa3b72b2c517ecc662ea4c1d6c))
* **configuration:** stage and recover replacement transactions ([8e19c48](https://github.com/pzyyll/langnext-app/commit/8e19c48c3f2a94f28283686dbad5b090f7db544a))
* **configuration:** undo a committed journal transaction as a new edit ([7878ac2](https://github.com/pzyyll/langnext-app/commit/7878ac25c64724549ba85a8651f65c2ee0420983))
* **crypto:** bind sync, recovery and ledger records to their owners ([3d4f289](https://github.com/pzyyll/langnext-app/commit/3d4f28941a287811327af04f656ce5ad2dc75836))
* **crypto:** seal portable configuration and history files ([893f55d](https://github.com/pzyyll/langnext-app/commit/893f55de3c1758b9be913da22f3caa40758f3b88))
* **document-translation:** add AI route gate, PDFium prompt, progress and cancellation UI ([c7ee07d](https://github.com/pzyyll/langnext-app/commit/c7ee07d9e8b29f21e67629aaf24955507438e00d))
* **document-translation:** add completed-state retranslate action ([da248ea](https://github.com/pzyyll/langnext-app/commit/da248eaa7809e753626cc062bd4a17e158cab020))
* **document-translation:** add verified on-demand PDFium runtime ([0e3d83f](https://github.com/pzyyll/langnext-app/commit/0e3d83f1f3564abf002162c632fadc6f8d150319))
* **document-translation:** default AI models to AI parsing ([9e67e64](https://github.com/pzyyll/langnext-app/commit/9e67e64aa56cc58347af0f8ceb042e399cdc522c))
* **document-translation:** require verified AI Timeline progress ([f0a9850](https://github.com/pzyyll/langnext-app/commit/f0a985082a7531d32a59dd415c05bf45d9b9141d))
* **document-translation:** round-trip AI route and accept XLSX files ([bbfc986](https://github.com/pzyyll/langnext-app/commit/bbfc9866c2e303e2881095337b8dfef841035199))
* **document-translation:** select AI route, preflight models, and save TXT results ([d5d23dd](https://github.com/pzyyll/langnext-app/commit/d5d23ddfd90b45bcaad3d4e3f3a79f6837a1dbfd))
* **document-translation:** show icons beside route options ([53d51db](https://github.com/pzyyll/langnext-app/commit/53d51dba20eacefa62753aff3cfc48fc53f7adf7))
* **document-translation:** stream live Agent activity in progress panel ([5398072](https://github.com/pzyyll/langnext-app/commit/539807224145b5fd3cf622d71cbd5303468eb268))
* **document-translation:** use sparkle icon for AI route ([5cdaf9c](https://github.com/pzyyll/langnext-app/commit/5cdaf9c9eebf27ceac94d70a5526c97c00911ab0))
* **language-detection:** add free Google detector detail page ([dc2b557](https://github.com/pzyyll/langnext-app/commit/dc2b557e8aac1c33cfd3bb8aa9d517b0ad10dcff))
* **models:** normalize saved model configuration ([efd6784](https://github.com/pzyyll/langnext-app/commit/efd6784a337ca8546fde14a6cc3d127a015ca632))
* **presets:** capture portable preset intent without credentials ([f5804cb](https://github.com/pzyyll/langnext-app/commit/f5804cbb3a356e4f672e8168c3f0e7ddf3f511e1))
* **quick-translate:** export and inspect encrypted history files ([adb21a3](https://github.com/pzyyll/langnext-app/commit/adb21a317f580d6e63f2e75381c310baeb5b2c9c))
* **quick-translate:** preview and atomically merge encrypted history ([2dabc6b](https://github.com/pzyyll/langnext-app/commit/2dabc6bcb093cf08482eafb9caf302e4773866bd))
* **quick-translate:** read complete saved history actions in one batch ([f28d159](https://github.com/pzyyll/langnext-app/commit/f28d1592c1825cdbd2e7b2f7431b84f0f8a63b22))
* **security:** store long-lived secrets in scoped OS slots ([44a8517](https://github.com/pzyyll/langnext-app/commit/44a85173b51eba37d8b6c03424472560da629fc3))
* **settings:** add configuration transfer preview and confirmation UI ([ceeb418](https://github.com/pzyyll/langnext-app/commit/ceeb418a59d05854b5317c7863e1e7194fcd5cbe))
* **settings:** add Google Drive sync section and conflict review ([2aed917](https://github.com/pzyyll/langnext-app/commit/2aed917623a4337b104121832c216377f6a2db0f))
* **settings:** expose Quick Translate history export and merge ([76c51bf](https://github.com/pzyyll/langnext-app/commit/76c51bf8e6951b8898b62a900784383050420ac3))
* **settings:** refine cloud sync UI design ([d094e5a](https://github.com/pzyyll/langnext-app/commit/d094e5a0062a2e8a7c72c6c00eb0ba2c9a235d70))
* **settings:** remember backup scope selections ([647228f](https://github.com/pzyyll/langnext-app/commit/647228f83fa603dfc2754f62a61faa5b46aa305f))
* **settings:** remove cloud sync scope note ([962d9ea](https://github.com/pzyyll/langnext-app/commit/962d9ea60b19e83cfeab3c49db3d1c786ff215d3))
* **settings:** remove redundant cloud sync hints ([c6bfb4c](https://github.com/pzyyll/langnext-app/commit/c6bfb4ce2e78e0da6db5ff5ed62e5499448a3f22))
* **settings:** show Google account email in sync settings ([127d734](https://github.com/pzyyll/langnext-app/commit/127d734b270a7f1b69c745045e4e786df49da79f))
* **settings:** show sync status and last sync time ([5967d0d](https://github.com/pzyyll/langnext-app/commit/5967d0d2ae8b25eeddf1431b258a422ddf364f5d))
* **settings:** simplify auto sync option copy ([3fe3e0e](https://github.com/pzyyll/langnext-app/commit/3fe3e0e4867fba75a29a666bf3c10ceaa0194e13))
* **settings:** simplify backup option groups ([1e2f602](https://github.com/pzyyll/langnext-app/commit/1e2f602ca82a446cd0b98a0fb0912a0ec6eca97a))
* **settings:** simplify cloud sync setup copy ([cb3073c](https://github.com/pzyyll/langnext-app/commit/cb3073c5d691ff285d862b04836b2456dacaaa8f))
* **settings:** streamline first-time sync flow ([9c32643](https://github.com/pzyyll/langnext-app/commit/9c32643b7ffa070d4ddd017c931bc37b3e6759db))
* **settings:** unify configuration and history backups ([5455bae](https://github.com/pzyyll/langnext-app/commit/5455baecee1e429c51c029d534e6d3befc1b14f2))
* **settings:** unify translation options under Translation ([e040e57](https://github.com/pzyyll/langnext-app/commit/e040e5730d0317dced14471ab662efdc6f07234b))
* **sync:** add bounded Google Drive head provider ([40a6aa2](https://github.com/pzyyll/langnext-app/commit/40a6aa228726b586d545907fdf08784c8c403e1e))
* **sync:** add bounded OAuth loopback callback listener ([a1c9874](https://github.com/pzyyll/langnext-app/commit/a1c987472b500df6c06ce726dee20a2343a5c581))
* **sync:** add opted-in coalesced automatic checks ([4cedfda](https://github.com/pzyyll/langnext-app/commit/4cedfda6cd587fae9088d5b916735472392d2d5d))
* **sync:** allow dismissing conflict review without changes ([ba9b32f](https://github.com/pzyyll/langnext-app/commit/ba9b32f13050efa1eb13d29769af6040ea7030fe))
* **sync:** configure Google Drive OAuth client ([5154f89](https://github.com/pzyyll/langnext-app/commit/5154f89644d49acab58b1b118e351cdaeaf9d836))
* **sync:** implement Google Drive PKCE auth and isolated refresh ([b77a234](https://github.com/pzyyll/langnext-app/commit/b77a234ceb4a41eacc5f4698f6e8cafa7d353243))
* **sync:** orchestrate sync and stage reviewed remote replacements ([b14e5bf](https://github.com/pzyyll/langnext-app/commit/b14e5bf5a6827d00c15d5f28c839ea4f26fd03de))
* **sync:** persist account-scoped encrypted sync ledger ([c563ef0](https://github.com/pzyyll/langnext-app/commit/c563ef00a1a20a34dc2974932c5ff83acfa2303e))
* **sync:** persist upload intents and recover them by readback ([a30682d](https://github.com/pzyyll/langnext-app/commit/a30682d10716ad68f18e911a578406934966af26))
* **sync:** preview reviewed changes and gate consequential choices ([f920b26](https://github.com/pzyyll/langnext-app/commit/f920b26e88b217f7abafbcce7500cd7753dc4271))
* **sync:** validate heads and decide convergence by clocks ([4c73888](https://github.com/pzyyll/langnext-app/commit/4c738889541379969a906f2f1f7091365181cd38))
* **updater:** link update dialog to GitHub Release ([71bb8b8](https://github.com/pzyyll/langnext-app/commit/71bb8b8711db363572d3fa464985989dfd526b51))


### Bug Fixes

* **agent:** provide macrotask hop on the NSH runtime ([f4cbe6a](https://github.com/pzyyll/langnext-app/commit/f4cbe6a67f2710df10d0c51e09dc7ae9c455a22a))
* **ai-document:** await durable send intent before dispatch ([38a3bbc](https://github.com/pzyyll/langnext-app/commit/38a3bbc962c011bba8b169235af6a1dd9ec3bbf5))
* **ai-document:** continue oversized text lines by byte offset ([a51e248](https://github.com/pzyyll/langnext-app/commit/a51e248c38a0828925694b922518dba550a7840d))
* **ai-document:** extract mapped PDF text with PDFium ([2d6873e](https://github.com/pzyyll/langnext-app/commit/2d6873e8089d5bf151f495ad7062b3b878bac5c5))
* **ai-document:** track durable responses before clearing retry guard ([7e67507](https://github.com/pzyyll/langnext-app/commit/7e67507a74bb6bd9933f48d219b151853c4ef244))
* **ai-document:** use public glyph bounds for PDF crops and overlays ([c47ebe9](https://github.com/pzyyll/langnext-app/commit/c47ebe95bcb9c2c07d36dcdc4917d6a30d5684dc))
* **ai:** contain non-square provider marks ([f05957a](https://github.com/pzyyll/langnext-app/commit/f05957af5d339da2354445506891a523f33f95c9))
* **backup:** preserve Google Cloud TTS preferences during export ([8567b9f](https://github.com/pzyyll/langnext-app/commit/8567b9f7b9cf4c578d940d275d3b2f057d1a522b))
* **configuration:** apply prepared imports on launch with stale review ([fdbb35e](https://github.com/pzyyll/langnext-app/commit/fdbb35ec826c3cd0e9492b753ad00a1fc6ae1693))
* **configuration:** gate credential changes on plain imports and match reconstruction ([4775299](https://github.com/pzyyll/langnext-app/commit/4775299f6d59a46b98f5415520888238b66b4f83))
* **configuration:** preview undo and swap committed receipts atomically ([86d5ac4](https://github.com/pzyyll/langnext-app/commit/86d5ac4d9107dad15caefb8479a12e0651101f3e))
* **configuration:** restore approved credentials through the replacement journal ([7973bd8](https://github.com/pzyyll/langnext-app/commit/7973bd88d997f753ce3c73fed8fa1e277f15e3bd))
* **configuration:** review and consent to approved credential changes ([9006249](https://github.com/pzyyll/langnext-app/commit/90062499dbfc202ba4d783a21deb8948b95de28a))
* **document-files:** allow confirmed overwrite saves ([34997ff](https://github.com/pzyyll/langnext-app/commit/34997fff761cb8550242a9cab495d4cffde844fb))
* **document-files:** offer XLSX in save dialogs and reopen saved workbooks ([9d204db](https://github.com/pzyyll/langnext-app/commit/9d204db1ace73966b5f074770f2b33b8c1a660c2))
* **document-translation:** align AI instructions and finalize sources ([403717e](https://github.com/pzyyll/langnext-app/commit/403717e4ec7cabc02859958234ddcd2d66e4c1fa))
* **document-translation:** align page decisions with interaction prototype ([a6b7c5a](https://github.com/pzyyll/langnext-app/commit/a6b7c5a2035cc615de459b4c43b7e8fb11bd361b))
* **document-translation:** animate slanted Timeline progress stripes ([d67dc13](https://github.com/pzyyll/langnext-app/commit/d67dc132b449bcc66bb08e09a40dbd81094f3d79))
* **document-translation:** cancel AI preparation before dispatch ([ee55b1b](https://github.com/pzyyll/langnext-app/commit/ee55b1bb52a5785a31a318f35bf7dd9c2cf84238))
* **document-translation:** clean obsolete PDFium revisions at startup ([3e020aa](https://github.com/pzyyll/langnext-app/commit/3e020aab2c47efb8a0f1a83c750e8c314606ac68))
* **document-translation:** clear cached AI results and allow another document ([4f1c954](https://github.com/pzyyll/langnext-app/commit/4f1c9547caa345132ebb9a1180cfe9806716eaee))
* **document-translation:** confirm uncertain AI retries explicitly ([ad21772](https://github.com/pzyyll/langnext-app/commit/ad21772d350d06bd98573d4fd97e9f3d13d9f15f))
* **document-translation:** explain AI model failures safely ([e3def5a](https://github.com/pzyyll/langnext-app/commit/e3def5a54a5e6f272c898c1875a6323bb61c1eda))
* **document-translation:** expose extract continuation cursor to models ([24d9a67](https://github.com/pzyyll/langnext-app/commit/24d9a67e4047ff4dfc6bce439a5d09ee1e9eafd1))
* **document-translation:** expose storage failure cause chain ([5a1fab5](https://github.com/pzyyll/langnext-app/commit/5a1fab5339e53ec8a6d2162aaf461b812392635f))
* **document-translation:** expose technical AI failure stage and stack ([6cabf1f](https://github.com/pzyyll/langnext-app/commit/6cabf1fc8932b5a92388d6213226e86c46347494))
* **document-translation:** keep provider details out of logs ([e051ad4](https://github.com/pzyyll/langnext-app/commit/e051ad48e604b9ba39888beef45c4c9678f327d8))
* **document-translation:** make Timeline activity log human-readable ([ddc22e5](https://github.com/pzyyll/langnext-app/commit/ddc22e5ba8a04e3f384be712f246237d54572bf7))
* **document-translation:** persist production AI job recovery ([0c76762](https://github.com/pzyyll/langnext-app/commit/0c767624b6d6ed0483866c2b440ed6c5c0227fc1))
* **document-translation:** preserve completed results across route switches ([2e27f86](https://github.com/pzyyll/langnext-app/commit/2e27f86f4c81f40f6802f1e43663e6a5a449fcc0))
* **document-translation:** preserve Timeline paths and interrupted retry evidence ([4e26e64](https://github.com/pzyyll/langnext-app/commit/4e26e647c650bfd278f5fe6151a5ca6fd5d592d4))
* **document-translation:** preserve Timeline text and distinguish active progress ([2e1b620](https://github.com/pzyyll/langnext-app/commit/2e1b62024042885c8aba854b3f0c8a112309d816))
* **document-translation:** recover interrupted Timeline operations ([3e82acb](https://github.com/pzyyll/langnext-app/commit/3e82acbc4d5b0db87bcc84b9b1392f3d0b8dde7d))
* **document-translation:** remove document turn limit ([91b2911](https://github.com/pzyyll/langnext-app/commit/91b2911dc71d291d48717d7e8fe3e253c6c95286))
* **document-translation:** restore responsive Timeline card hierarchy ([e2bccde](https://github.com/pzyyll/langnext-app/commit/e2bccdea5e2042bd2c209e3a1bda8e1a75a84155))
* **document-translation:** restore Timeline repair evidence ([c38516c](https://github.com/pzyyll/langnext-app/commit/c38516c6774f339a0e4e47a904e5e2da9e8e8c4a))
* **document-translation:** retry transient AI failures and report diagnostics ([395d5fe](https://github.com/pzyyll/langnext-app/commit/395d5fe53c531f6dc175fcba1c41cb82d8cefd85))
* **document-translation:** update timeline process disclosure copy ([c5988f6](https://github.com/pzyyll/langnext-app/commit/c5988f6326cd329b7ab14deddc34f98970b9e5e3))
* **integrations:** move dictionary to fourth navigation item ([12bcfe6](https://github.com/pzyyll/langnext-app/commit/12bcfe6ab0801c611c666cfe915b4a751b13f704))
* **locales:** rename Chinese OCR label to 文本识别 ([9eaadec](https://github.com/pzyyll/langnext-app/commit/9eaadec47e8ee282f5596a329977b043f482b299))
* **locales:** simplify Google detector disclosure ([c8016e9](https://github.com/pzyyll/langnext-app/commit/c8016e9764eac29e49846843fcd9f175cd881237))
* **settings:** keep one unsynced status label ([8f31193](https://github.com/pzyyll/langnext-app/commit/8f31193952dfc415a01a4a4bc03f360eabe80470))
* **settings:** right-align backup action buttons ([aa64bb4](https://github.com/pzyyll/langnext-app/commit/aa64bb4c67245a8654f773bd83904ac64ddb12c8))
* **startup:** allow cancelling stale configuration proposals on startup error ([254c762](https://github.com/pzyyll/langnext-app/commit/254c762df1d9e4a86f54aaba467eb5e623ebc507))
* **sync:** activate reviewed remote configuration on next launch ([0007a21](https://github.com/pzyyll/langnext-app/commit/0007a21f18b7835adbd1fedbb589e0b54cfdca30))
* **sync:** authorize every sync publish path against observed versions and verified capture ([9070f17](https://github.com/pzyyll/langnext-app/commit/9070f170f979cdbfd25da8922efffbd5078f2776))
* **sync:** avoid blocking startup on optional automatic checks ([9c4c45f](https://github.com/pzyyll/langnext-app/commit/9c4c45f2425be2ab35398a94244390cbdab9c2b6))
* **sync:** bind auto-sync lifecycle, resume handling and request cancellation ([5686710](https://github.com/pzyyll/langnext-app/commit/5686710b18c641dd47608d31b22aa0f3fc47acb7))
* **sync:** carry conflict resolution across bystander, drift and first-join paths ([4e881fb](https://github.com/pzyyll/langnext-app/commit/4e881fb8dc657ff7a034413fa0755ebdf6f66873))
* **sync:** configure Google desktop OAuth credentials for local and release builds ([5675416](https://github.com/pzyyll/langnext-app/commit/5675416491d6ee5bb05472ef8ea817fa5f9392ee))
* **sync:** control automatic checks immediately from settings ([4878310](https://github.com/pzyyll/langnext-app/commit/48783107fed0fa2ddde5bbf2d23998ddf5435ca2))
* **sync:** log safe Google OAuth exchange diagnostics ([ded4f2a](https://github.com/pzyyll/langnext-app/commit/ded4f2a3e11e6224590b25e05cfc52fc398dc06c))
* **sync:** pause on capture failures and recover uncertain writes ([21bfb3a](https://github.com/pzyyll/langnext-app/commit/21bfb3ac6ab3f526f619f94259046ec0af43c840))
* **sync:** protect committed sync receipts until owner acknowledgment ([58ca3d8](https://github.com/pzyyll/langnext-app/commit/58ca3d8daf577f2d73964cb1d8a2ee0e915320bf))
* **sync:** require approval for credential publication ([afd51a3](https://github.com/pzyyll/langnext-app/commit/afd51a344ea04ffc4d31f63875e942d5eabfa08d))
* **sync:** resolve concurrent edits with joined-clock publication ([91c51a4](https://github.com/pzyyll/langnext-app/commit/91c51a4f9138d8ef30da67142b573e55e6d84655))
* **sync:** route first use through reviewed adoption and publication ([c7bd6c0](https://github.com/pzyyll/langnext-app/commit/c7bd6c050037b4ac7cb2fc3b153ad8759f2e7d8b))
* **sync:** separate dataset policy acceptance from key access and publication ([8186559](https://github.com/pzyyll/langnext-app/commit/8186559af26b05bc41a211f3bb60fdd464a22068))
* **sync:** serialize account mutations and block unreviewed automatic publishes ([ddd9b7a](https://github.com/pzyyll/langnext-app/commit/ddd9b7aa162f8ced97858e94b29ab8b218178e34))
* **ui:** avoid signal writes inside reactive effects ([599cae8](https://github.com/pzyyll/langnext-app/commit/599cae852c546bd6b3426849706248f05aebd604))

## [0.4.0](https://github.com/pzyyll/langnext-app/compare/v0.3.1...v0.4.0) (2026-12-15)


### Features

* **ai:** register opencode-go provider and verify routing ([8882e1f](https://github.com/pzyyll/langnext-app/commit/8882e1f655a977fb01f1121b38cf70fbbbd2856f))
* **ai:** reuse official Pi providers and model facts ([df7cd67](https://github.com/pzyyll/langnext-app/commit/df7cd67469417ebd2b61740dbc7b5d6130b477e0))
* **ai:** share protocol thinking validation across editor and runtime ([c450600](https://github.com/pzyyll/langnext-app/commit/c450600f73cb9b9cdb51f8b891b446e716638dbd))
* **ai:** support multi-API factory routing and session propagation ([53ae2b9](https://github.com/pzyyll/langnext-app/commit/53ae2b9adba898df6aa76105689faf6f08a7523b))
* **document-translation:** show channel icon beside preset name ([42e810a](https://github.com/pzyyll/langnext-app/commit/42e810ab009a3f50a9ede8080357d314764ad30a))
* **image-translation:** use the OCR channel's own icon ([af26ab4](https://github.com/pzyyll/langnext-app/commit/af26ab4cc914294d9b77f77a992d097512576f1b))
* **models:** edit and persist reasoning levels ([e80a234](https://github.com/pzyyll/langnext-app/commit/e80a2349fedc06229f75c85410357e5d45ddf6e1))
* **models:** reveal saved API key from masked field ([d21e210](https://github.com/pzyyll/langnext-app/commit/d21e210fcaa390e5aab17feb3d54121b491320a7))
* **presets:** bind reasoning levels per model ([bade20f](https://github.com/pzyyll/langnext-app/commit/bade20fb1204cf1519ed12cf1486d9a8ed3d3a76))
* **presets:** redesign LLM models as draggable expandable list ([6d802ed](https://github.com/pzyyll/langnext-app/commit/6d802ed9c921d6a6773dde787c8e429ff548c2cc))
* **presets:** remove temperature/max-tokens and align preset layout ([5bc99eb](https://github.com/pzyyll/langnext-app/commit/5bc99eb0a9fa87b3ab7e5e9cbf3b4baba3f33714))
* **quick-translate:** add dot-wave translating indicator ([18da242](https://github.com/pzyyll/langnext-app/commit/18da2421b9ae33fcc5a4527422824ee8687e0a19))
* **settings:** unify AI model chain UI with per-model thinking levels ([74db2b4](https://github.com/pzyyll/langnext-app/commit/74db2b495d7cc6d594b7aaca030d03162182b757))
* **ui:** consolidate models, presets, and capabilities under integrations ([eb83376](https://github.com/pzyyll/langnext-app/commit/eb83376e82f306c755575d2159dfa72dff58b8e4))
* **ui:** unify credential fields with masked reveal ([890ccd7](https://github.com/pzyyll/langnext-app/commit/890ccd73db49394936905c498bd29e9817e38bb2))


### Bug Fixes

* **agent:** include effective tool model APIs in document recovery fingerprint ([b8d3e39](https://github.com/pzyyll/langnext-app/commit/b8d3e39e7817cc1f4ac69df43a3c3fd522c9417e))
* **ai:** align thinking choices with model and protocol constraints ([4592fdf](https://github.com/pzyyll/langnext-app/commit/4592fdfec7c4468e8d8470581926ac7cfa26081d))
* **ai:** constrain official OpenAI Chat thinking values ([4a589e1](https://github.com/pzyyll/langnext-app/commit/4a589e1d48ebe6a42142879109dca4d6c8f6c52c))
* **ai:** convert OpenCode Go Messages effort for deepseek-v4.1-flash ([2788e81](https://github.com/pzyyll/langnext-app/commit/2788e819410df99b3a921fc71e3aca94e5f81bd1))
* **ai:** declare managed session headers on provider definitions ([724af10](https://github.com/pzyyll/langnext-app/commit/724af100523764be5d07ecce1f2f10992c005bf9))
* **ai:** deliver mapped thinking values across all protocols ([7f3d6dc](https://github.com/pzyyll/langnext-app/commit/7f3d6dc98695817d6de86b047d5eb9f40818aed5))
* **ai:** derive thinking levels from the effective Pi model ([894c5cc](https://github.com/pzyyll/langnext-app/commit/894c5ccc77dfee1495c032be235c5d94c4f4dc1e))
* **ai:** enforce model-specific thinking values on official OpenAI Chat ([b606a99](https://github.com/pzyyll/langnext-app/commit/b606a9994194739d1a8b32eb1586f6a6d4c28d0d))
* **ai:** honor custom thinking table when built-in reasoning is false ([59a6ce9](https://github.com/pzyyll/langnext-app/commit/59a6ce93f1bd5200f887bcd1a7b0edf0473dcf3e))
* **ai:** honor saved model facts and thinking levels ([205bd74](https://github.com/pzyyll/langnext-app/commit/205bd745322a22f897a47fb4c90697a80267b190))
* **ai:** preserve Gemma 4 thinking levels with uppercase catalog values ([be43eec](https://github.com/pzyyll/langnext-app/commit/be43eec320aea016df038a1c655c444f2358ed44))
* **ai:** reject incomplete and refused generations ([e7ced4e](https://github.com/pzyyll/langnext-app/commit/e7ced4e8ef0fd84bbc6afbb01f7632cb3253a642))
* **ai:** reject prototype keys in executable API capabilities ([1bb2d26](https://github.com/pzyyll/langnext-app/commit/1bb2d26520bebf0807ba03c8cbe25a60b21e54e7))
* **ai:** require explicit mappings for extended thinking levels ([e01e708](https://github.com/pzyyll/langnext-app/commit/e01e70808e31ebf11d5cdfdbf2dd27f61a664376))
* **ai:** send DeepSeek Messages adaptive effort on the official root ([213c3a0](https://github.com/pzyyll/langnext-app/commit/213c3a00fe75155192398c5e95c96caafe0ef7b9))
* **ai:** separate default reasoning from explicit off payloads ([356c8c0](https://github.com/pzyyll/langnext-app/commit/356c8c012e1878bf72d2ae854f49daf928f3947a))
* **ai:** share the effective thinking model with presets and translation ([f4c072c](https://github.com/pzyyll/langnext-app/commit/f4c072cc1b36b020f75993dd06e6d097cafcae2c))
* **ai:** stop falling back to official catalog when saved model facts are null ([1caaf8b](https://github.com/pzyyll/langnext-app/commit/1caaf8bf143380e49978fbf49af28977aa3dd88b))
* **document-translation:** own local document handles per job run ([118bfbd](https://github.com/pzyyll/langnext-app/commit/118bfbd1117fe2d4e3f6e8cbb866564fa40b81e2))
* **document-translation:** rename native API route to document API ([5f17fc4](https://github.com/pzyyll/langnext-app/commit/5f17fc400dcb9119f75fa254c785fbd074339ae2))
* **image-translation:** reset running state when restoring history ([74ccf9f](https://github.com/pzyyll/langnext-app/commit/74ccf9fd6c9868eae12585e5097ceab372aac13f))
* **models:** normalize missing thinking fields when opening model config ([23400d0](https://github.com/pzyyll/langnext-app/commit/23400d00d2e47d43cb2d43fa38f058af688218dc))
* **models:** unify model fetching copy ([96f2392](https://github.com/pzyyll/langnext-app/commit/96f2392cb1282a864303e4ec0775d8d1ea6ed917))
* **translation:** honor cancellation during Google Cloud usage recording ([b73dcb5](https://github.com/pzyyll/langnext-app/commit/b73dcb5ad0725e0ad50a330b233cf153772b9fab))
* **translation:** keep failure causes across model fallback ([544a94e](https://github.com/pzyyll/langnext-app/commit/544a94ecdd8cbf93e3d50d6653d1593fc176b511))
* **ui:** display raw pi-ai thinking level names without localization ([f692aa3](https://github.com/pzyyll/langnext-app/commit/f692aa3709da2883464c96b05949ebaf4ac21e4c))


### Reverts

* **quick-translate:** restore D dot-wave timing ([b13ee6e](https://github.com/pzyyll/langnext-app/commit/b13ee6e25526ec6b44589593bf0a56775974e774))

## [0.3.1](https://github.com/pzyyll/langnext-app/compare/v0.3.0...v0.3.1) (2026-12-12)


### Bug Fixes

* **selection:** read focused windowless documents and allow copy fallback ([8119d83](https://github.com/pzyyll/langnext-app/commit/8119d83d965162bf92a96e2da9252e800117ee3e))

## [0.3.0](https://github.com/pzyyll/langnext-app/compare/v0.2.1...v0.3.0) (2026-12-10)


### Features

* **app:** assemble built-in feature modules at startup ([9927a2e](https://github.com/pzyyll/langnext-app/commit/9927a2eef7dc3a866fdfea28e13ce68466bef2a4))
* **deepl:** translate documents through the file protocol ([ce4c104](https://github.com/pzyyll/langnext-app/commit/ce4c10483b2d605b62df03ca792af5f749b3a549))
* **document-translation:** add local TXT, Markdown, and DOCX translation ([170f882](https://github.com/pzyyll/langnext-app/commit/170f882d1fc9e668246c6c1902d5bd1c24e66014))
* **document-translation:** add the document page to the main window ([fa5b33c](https://github.com/pzyyll/langnext-app/commit/fa5b33cd9895ea7231cabcca43a3390bd2ce922c))
* **document-translation:** redesign onboarding and workspace UI with quota and history ([d378de3](https://github.com/pzyyll/langnext-app/commit/d378de323d94c64b2d4b989afeea00483a091b33))
* **document-translation:** run one document job without resubmitting it ([30c0a83](https://github.com/pzyyll/langnext-app/commit/30c0a8310343181ab5d9807920139ec7fc0fc364))
* **document-translation:** store recent history in SQLite ([a240265](https://github.com/pzyyll/langnext-app/commit/a240265bccc6551d9173cc5b5a9e790d9dbddfb7))
* **document-translation:** streamline UI, support auto target, and unify page layout ([45b29b4](https://github.com/pzyyll/langnext-app/commit/45b29b449cb3b7652f89566ad7d325abfff64094))
* **http:** send document calls without logging their contents ([d9d80b7](https://github.com/pzyyll/langnext-app/commit/d9d80b769bdb888f2eec734f410f622f4b5f77f7))
* **image-translation:** add Images page with positioned OCR and composed results ([b3cdf9a](https://github.com/pzyyll/langnext-app/commit/b3cdf9a73350f4a0746aff8f49f05e25b5ad9d34))
* **image-translation:** add the Images page ([51b337e](https://github.com/pzyyll/langnext-app/commit/51b337e76cee98eb5862e54b0193154019b6c820))
* **image-translation:** align the empty Images dropzone with the prototype ([503f1a5](https://github.com/pzyyll/langnext-app/commit/503f1a57fe8e6323104d7b51003b08874b63038a))
* **image-translation:** align the Images page with the supplied prototype ([8026f8f](https://github.com/pzyyll/langnext-app/commit/8026f8ff2c9166dbb0e6297a7a4d6296c6c96cc6))
* **image-translation:** animate unified translation progress and preview stage ([f50bf94](https://github.com/pzyyll/langnext-app/commit/f50bf9491742256b33c8ae05fb87809e89936b7d))
* **image-translation:** keep the toolbar choices across launches ([0d24efb](https://github.com/pzyyll/langnext-app/commit/0d24efb41bb4f4d48605e4f791d20ce5b85f2848))
* **integrations:** hide the document receipt inside the job ([90b280d](https://github.com/pzyyll/langnext-app/commit/90b280dde07c77456ce3dfbb1ffb74a2231bb725))
* **integrations:** register Anki as a wordbook destination ([6610af3](https://github.com/pzyyll/langnext-app/commit/6610af3c1fd14340fddc5f939b7936d36f3d6321))
* **integrations:** register DeepL document translation ([32b930b](https://github.com/pzyyll/langnext-app/commit/32b930b8db27bd5f3ed51d833394bf0d4b22dcc7))
* **platform:** open and save document files locally ([65958b1](https://github.com/pzyyll/langnext-app/commit/65958b17d13d290539b6794b3ed0f1ff74ef522a))
* **presets:** opt DeepL presets into document translation ([98dff81](https://github.com/pzyyll/langnext-app/commit/98dff81b2b437d3c5491af5afbfbdb5488c10af3))
* **quick-translate:** blink a block cursor while a reply streams ([c360688](https://github.com/pzyyll/langnext-app/commit/c36068804730bc78ca19afe0214d7453eff2727f))
* **settings:** host Wordbook destinations from the integration registry ([dafd9d0](https://github.com/pzyyll/langnext-app/commit/dafd9d0f531216de8cb6ead887f8dcda8a11540a))
* **settings:** render sections from assembled feature modules ([425cc90](https://github.com/pzyyll/langnext-app/commit/425cc90976c8c54dbea9dc0f9224358ee4f230f1))
* **sidebar:** put documents and images above channels ([6e6eef6](https://github.com/pzyyll/langnext-app/commit/6e6eef6523235620720b5960ec2b42ce149e5ad5))
* **wordbook:** dispatch collection to one selected destination ([d7124ce](https://github.com/pzyyll/langnext-app/commit/d7124ce042280e483b3e77226c0a5169f0aebe9b))


### Bug Fixes

* **document-translation:** ask to turn on the switch when an account exists ([b7394c8](https://github.com/pzyyll/langnext-app/commit/b7394c85dc7f53248f0360e067a214b55845e95c))
* **document-translation:** fall back when the Markdown handler fails ([3741fee](https://github.com/pzyyll/langnext-app/commit/3741feef54c39a39d61a4886f6f7b0445ed1677d))
* **document-translation:** open Markdown results and remove duplicate hints ([ff36e52](https://github.com/pzyyll/langnext-app/commit/ff36e52a4035cea051928cecafe29008ae76fcf2))
* **document-translation:** open Markdown results in a text editor ([57d2a55](https://github.com/pzyyll/langnext-app/commit/57d2a55aac0a80da3e6585a0954d082355e9277a))
* **http:** keep text request records valid for multipart uploads ([b9a35a6](https://github.com/pzyyll/langnext-app/commit/b9a35a64d970c6315fcecef7a2dd24fbf626d88a))
* **image-translation:** save the translated copy with the image's own extension ([b85c6c6](https://github.com/pzyyll/langnext-app/commit/b85c6c6bffffa49f4204812f6aee088957bbca58))
* **image-translation:** trim the empty hint and keep the history row inside its card ([1e856cf](https://github.com/pzyyll/langnext-app/commit/1e856cf813adadd835b1994f23d59db29fda9e8f))
* **settings:** keep the TTS sample and Save on one row ([5cb6c87](https://github.com/pzyyll/langnext-app/commit/5cb6c872fc7d46295289bc78bc59845435313439))
* **shell:** open the first rail destination on startup ([34261bf](https://github.com/pzyyll/langnext-app/commit/34261bff9d015e0304eb3c1c5de6befc525e3b0b))
* **sidebar:** use solid icons for selected document and image ([5035e0f](https://github.com/pzyyll/langnext-app/commit/5035e0f8ba1bf36b74d6646d44d7499e7523b6a4))
* **sidebar:** use the lined document icon for documents ([f5c1e70](https://github.com/pzyyll/langnext-app/commit/f5c1e7068aa44323d4a79c0304b0d17c612865d0))
* **wordbook:** discard replies for a changed destination ([342580c](https://github.com/pzyyll/langnext-app/commit/342580c716d09b185d376293f3098c66b60dc191))
* **wordbook:** hide collection for unreadable credentials ([b476de0](https://github.com/pzyyll/langnext-app/commit/b476de002a80442cb2943a615bf21d17ab2f30e4))
* **wordbook:** propagate unexpected destination load failures ([f9a5033](https://github.com/pzyyll/langnext-app/commit/f9a5033bdc01ff210952ab9b49ec4c41845a4c01))

## [0.2.1](https://github.com/pzyyll/langnext-app/compare/v0.2.0...v0.2.1) (2026-12-08)


### Features

* **update:** enable signed in-app updates: the app reads `latest.json` from the newest GitHub release, checks it with the packaged public key, and installs the platform archive on restart or quit

### Build System

* name the Windows release assets after their version and sign the update manifest in the release job

## [0.2.0](https://github.com/pzyyll/langnext-app/compare/v0.1.1...v0.2.0) (2026-12-08)


### Features

* **macos:** pick dictionary files with the system panel ([62dc076](https://github.com/pzyyll/langnext-app/commit/62dc076e921f4f08b834cce6f20df78135681f95))
* **macos:** run local OCR and sentence alignment on Intel Macs ([e09a646](https://github.com/pzyyll/langnext-app/commit/e09a6469a9b39a9b6052aca0d65cc8db3bf0194b))
* **macos:** show sentence alignment where the model runs ([5dfd22d](https://github.com/pzyyll/langnext-app/commit/5dfd22dc3dcb6048326f278cb195df2564f92290))
* **settings:** show every macOS permission with its state ([ab3c8e7](https://github.com/pzyyll/langnext-app/commit/ab3c8e7e489bfccfda15a7b3f6aca56861b84703))
* **updater:** add Check for Updates menu entry ([e660d2f](https://github.com/pzyyll/langnext-app/commit/e660d2f4c66637676b4c13007c0e8568614a32d5))


### Bug Fixes

* **build:** link the Clang runtime for Apple Silicon ONNX Runtime ([87e1946](https://github.com/pzyyll/langnext-app/commit/87e19461bdb0357e1202a35a01b256f6b225115b))
* **macos:** capture the rectangle the window server reports ([e871968](https://github.com/pzyyll/langnext-app/commit/e8719686cbf5592fefb5a0bac46f05f278ca0248))
* **macos:** capture the screen after the selection surface closes ([bdf4941](https://github.com/pzyyll/langnext-app/commit/bdf494190d33668ffd3eae81b40c56d5ec809a73))
* **macos:** dim the selection surface with a valid color ([a36d027](https://github.com/pzyyll/langnext-app/commit/a36d02711ac4bf8e7c666c3f575bf8a1f3470881))
* **macos:** end the selection where the button is released ([9de9782](https://github.com/pzyyll/langnext-app/commit/9de9782ea4fcfe27c7cd7e25c42525e079421b0e))
* **macos:** gate PaddleOCR and alignment on the host architecture ([f94838f](https://github.com/pzyyll/langnext-app/commit/f94838f3a3efc63df2b368a7d9e86d9d7eb731e4))
* **macos:** grant the overlay windows the selection surface needs ([a4869b6](https://github.com/pzyyll/langnext-app/commit/a4869b6b981dfc8d094199ec0f79953dd93a79ac))
* **macos:** inset app icon to 824px squircle per NSH and Apple guidelines ([070eb4e](https://github.com/pzyyll/langnext-app/commit/070eb4e1b7fce5e169fd7c9e6519e4c67411a0af))
* **macos:** let the alignment model download on Apple Silicon ([6d9c796](https://github.com/pzyyll/langnext-app/commit/6d9c796720b1f2fa00781d5492201c10d4a5015a))
* **macos:** let the selection surface take the pointer and fill its window ([efaa080](https://github.com/pzyyll/langnext-app/commit/efaa080deb6160ee6f859dace5f178de1904b58d))
* **macos:** mount the screen selection surface in the app ([39602e4](https://github.com/pzyyll/langnext-app/commit/39602e4698ac4fb5beae785c6abd7fd7739828ef))
* **macos:** read the selection the drag named, not the app's own focus ([84212c5](https://github.com/pzyyll/langnext-app/commit/84212c5122f20345f8431bb2dd11c08f9558776d))
* **macos:** run the event tap's loop so the double-copy arrives ([cdc6634](https://github.com/pzyyll/langnext-app/commit/cdc6634483bdf65823058a9360165d8c228a5ea8))
* **macos:** say which keys the app's own selection surface reads ([0043a7d](https://github.com/pzyyll/langnext-app/commit/0043a7de932251526d216019b340634153c84ce3))
* **macos:** take the release from the mouse while it drags ([963862d](https://github.com/pzyyll/langnext-app/commit/963862d2417852b82d53165eae338f505f115bad))
* **quick-translate:** name Input Monitoring when double copy cannot start on macOS ([f9aaf67](https://github.com/pzyyll/langnext-app/commit/f9aaf67a1c5e0eea4e30f757a0dcd79a22cfa751))
* **screen-capture:** align macOS overlay mask and dashed border with Windows ([8d07e43](https://github.com/pzyyll/langnext-app/commit/8d07e43ec78be39ed184cbdc6a374c65e35072bb))
* **settings:** use card foreground color on permissions card labels ([2a8b5b2](https://github.com/pzyyll/langnext-app/commit/2a8b5b29c58f70a2067c04545ecbfc18905b364a))
* **updater:** use compact themed update dialog ([51282b5](https://github.com/pzyyll/langnext-app/commit/51282b56575eac8cf09644bcf8fa9a0b3cf8717c))

## [0.1.1](https://github.com/pzyyll/langnext-app/compare/v0.1.0...v0.1.1) (2026-12-07)


### Bug Fixes

* **dictionary:** avoid reloading HTML entry when drawer notice state changes ([cee1347](https://github.com/pzyyll/langnext-app/commit/cee134799b20ed289bcfecc407894213a9e93309))
* **dictionary:** move drawer error notices below tabs as dismissible banners ([37db33e](https://github.com/pzyyll/langnext-app/commit/37db33e9cd1a9e8ad6407b3a2d60108c831941b7))
* **quick-translate:** unify output surface background and keep last card divider ([fceb019](https://github.com/pzyyll/langnext-app/commit/fceb019df0b77c23aa6b9cdcebbcde50caa2cfdd))
* **sentence-alignment:** save the semantic model under models ([638d0e4](https://github.com/pzyyll/langnext-app/commit/638d0e420f76e01340820ac1402024c13554a084))
