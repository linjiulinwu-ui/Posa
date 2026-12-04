<!-- doc: privacy -->
# Política de Privacidade do Posa

Versão: 2026-11-22. Aplica-se ao Posa 2.84 (Android e desktop). Situação: minuta, aguardando revisão jurídica.

Esta política explica o que o Posa coleta, onde guarda, com quem compartilha, por quanto tempo mantém e como você controla e apaga.
**O Posa funciona com a sua própria chave: a IA vem do provedor que você escolher. O Posa nunca recebe sua chave nem guarda suas conversas em servidores próprios.**

## 1. O que coletamos

| Informação | Onde fica | Quando |
|---|---|---|
|Seu texto de pose e as respostas da IA | **Apenas na memória do aparelho**; some ao fechar a página | A cada conversa |
|Os últimos turnos de contexto | Memória do aparelho (enviados junto com a requisição ao modelo) | A cada conversa |
|As poses que você salva (snapshot do esqueleto e miniatura) | localStorage do aparelho (posa.fit.static-poses.v1, até 300) | Ao salvar |
|Memória e identidade da IA | localStorage do aparelho (posa.memory.v1 até 200 / posa.identity.v1) | Quando a IA lembra de uma preferência |
|Preferências de interface (idioma, nível de permissão, busca web, modelo, estilo de repouso, personagem) | localStorage do aparelho | Ao mudar as configurações |
|Zoom da visualização | sessionStorage do aparelho (posa.zoom.stage-scale) | Ao aplicar zoom |
|Modelos 3D importados | IndexedDB do aparelho (posa.local-characters) | Ao importar um GLB |
|Arquivos escritos pela própria IA | IndexedDB do aparelho (posa-agent-fs) | Quando a IA usa uma ferramenta de arquivo |
|Registros de teste (**só se você ativar «registrar dados de teste»**) | localStorage do aparelho (posa.test-records.v1, com limite de tamanho) e IndexedDB (posa-feedback-v3) | Depois de ativar |
|Chave de API | Desktop: ~/.posa/agent-keys.json (AES-256-GCM; chave-mestra protegida por DPAPI do Windows). Android: armazenamento privado do app (chave no Keystore do sistema) | Ao salvar a chave |

> **Importante**: a chave de API nunca entra no navegador, nem no localStorage, nem no app, e não é distribuída com o app.

## 2. O que sai do seu aparelho e quem recebe

Seu navegador **fala apenas com o proxy local em 127.0.0.1**; todas as transferências externas passam por esse serviço local. O navegador nunca se conecta diretamente a um domínio externo.

| Destinatário | O que é enviado | Finalidade | Quando |
|---|---|---|---|
|O provedor de IA escolhido em Ajustes (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter e outros) |Seu texto de pose, o contexto recente, os ângulos articulares atuais, os candidatos de pose, suas poses salvas e a memória da IA |Entender sua intenção e propor um plano executável |Após o seu consentimento, a cada turno de IA |
|O mesmo provedor (verificação visual) |**Capturas de tela do personagem** |Permitir que a IA veja antes de julgar |Quando «permitir revisar capturas do personagem» estiver ativo |
|O mesmo provedor (quando você anexa uma foto) |**A foto que você anexou** |Extrair informações úteis de pose a partir de uma foto de referência |Quando você anexa uma foto no chat |
|DeepSeek (busca web e leitura de página) |A consulta (até 128 caracteres) e a URL a buscar |Buscar páginas públicas e ler uma página |Com a busca em «automático» ou com sua confirmação |
|Endpoints de catálogo de modelos |Apenas a chave de API |Descobrir os modelos disponíveis |Ao abrir Ajustes ou trocar de provedor |
|Provedores (sonda de validade da chave) |A string fixa «好» |Verificar se a chave é válida ou está sem saldo |Ao salvar a chave ou abrir Ajustes |

**Antes do primeiro envio, o Posa informa separadamente o destinatário, o conteúdo e a finalidade, e deixa você aceitar ou recusar. Se você recusar, nenhuma dessas requisições é enviada, e a biblioteca local de poses, suas poses salvas e a edição de poses continuam funcionando.**
Você pode retirar o consentimento em Ajustes → Privacidade. Após a retirada, nenhuma dessas requisições é enviada.

## 3. Retenção

- **Dados no aparelho**: mantidos até você apagá-los. Poses salvas têm limite de 300, a memória da IA de 200, e os registros de teste têm limites de tamanho; **os eventos de teste no IndexedDB hoje não expiram sozinhos** (a verificar: adicionar limpeza em um toque e um prazo de retenção).
- **Dados enviados aos provedores**: por quanto tempo ficam e se são usados para treino seguem **a política de cada provedor**. O Posa não assume compromisso nem tem confirmação por escrito (a verificar: confirmar com cada provedor e listar aqui).
- **Busca web**: a consulta e a URL vão para os serviços de busca e leitura da DeepSeek, com a mesma ressalva (a verificar).

## 4. Suas escolhas

|O que você quer |Onde |
|---|---|
|Não enviar capturas do personagem |Ajustes → Modelos e serviços → desative «permitir revisar capturas do personagem» |
|Desligar totalmente a busca web |Ajustes → Modelos e serviços → Busca web → Desligada |
|Retirar o consentimento |Ajustes → Privacidade → Retirar consentimento |
|Apagar a memória da IA |Ajustes → Privacidade → Apagar memória da IA |
|Apagar todos os dados locais |Ajustes → Privacidade → Apagar todos os dados do aparelho |
|Apagar uma pose salva |Apague no painel de poses salvas (dá para desfazer) |
|Apagar a chave de API |Ajustes → Modelos e serviços → Apagar chave |
|Usar o app sem IA |Basta não aceitar; a fototeca, as poses salvas, a edição e a exportação PNG funcionam offline |

## 5. Menores

O produto é destinado a adultos e não coletamos de propósito dados pessoais de menores.
(A verificar: limite de idade por região, fluxo de consentimento do responsável e como a idade é confirmada.)

## 6. Mudanças e contato

Se esta política mudar, a data de vigência aparece no app em Ajustes → Privacidade.
(A verificar: razão social, e-mail de contato, contatos por região e se há encarregado de proteção de dados.)

<!-- doc: terms -->
# Termos de Uso do Posa

Versão: 2026-11-22. Aplica-se ao Posa 2.84. Situação: minuta, aguardando revisão jurídica.

## 1. Aviso importante

**As poses geradas são apenas referência fotográfica; ajuste-as ao seu estado físico e ao ambiente da fotografia.**

O Posa produz **parâmetros de pose corporal e sugestões**, não orientação médica, de reabilitação ou de exercício.
Julgue e ajuste sempre cada pose conforme a sua saúde, o cansaço, o espaço e a luz em volta;
pare imediatamente se sentir desconforto, dor ou perda de equilíbrio e siga primeiro o orientação de um médico, treinador ou da equipe presente.
Você assume as consequências de copiar exatamente uma pose sugerida.

## 2. O serviço

O Posa é uma ferramenta de pose com IA e um corpo digital: você descreve em linguagem natural a pose que quer, a IA produz parâmetros de articulação executáveis e o app renderiza a prévia do personagem no seu aparelho.
A versão atual inclui uma fototeca de poses (500 poses comuns em 10 categorias), salvar e restaurar poses, editar poses, exportar PNG e, opcionalmente, busca na web e análise de fotos de referência.

## 3. Sua conta e seu aparelho

O Posa usa a IA **com a sua própria chave de API**: você informa a chave de um provedor, o serviço local a criptografa e guarda, e ela nunca entra no navegador nem no app.
Custos e responsabilidades pelo uso dessa chave seguem o seu acordo com o provedor.
(A verificar: se há sistema de contas, se há planos pagos e as regras de contas para menores.)

## 4. Seu conteúdo e sua licença

- O texto que você digita, as fotos que anexa e as poses que salva são **seu conteúdo**.
- Você concede ao Posa apenas o **necessário para prestar o recurso que pediu** (por exemplo, enviar seu texto e seus parâmetros ao provedor de modelo escolhido para ele produzir uma sugestão).
- O Posa não usa seu conteúdo para publicidade, perfilamento ou venda a terceiros, e não o transfere para fora dos destinos listados na política de privacidade.
- Você pode apagar poses salvas, limpar a memória e retirar o consentimento a qualquer momento.

## 5. Disponibilidade e mudanças

O Posa é oferecido «na medida do possível», sem garantia de interrupção do serviço nem de adequação de um resultado a uma fotografia específica.
Parâmetros de pose gerados por IA podem ser imprecisos e exigem sua própria verificação.
Podemos atualizar recursos, compatibilidade de modelos ou padrões; quando a forma de tratar dados mudar, a política é atualizada e a data de vigência aparece no app.

## 6. Limitação de responsabilidade

Na máxima extentão permitida por lei, o Posa e seus colaboradores não respondem por quaisquer perdas diretas ou indiretas decorrentes do uso do serviço.
Nada aqui exclui os direitos que a legislação local de consumo lhe concede.

## 7. Lei aplicável e contato

(A verificar: razão social, sede, lei e foro aplicáveis, resolução de disputas, e-mail de contato e forma de comunicação das mudanças.)
