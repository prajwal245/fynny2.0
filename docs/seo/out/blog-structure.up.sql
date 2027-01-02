-- Blog structure from the AEO/GEO plan (3.1 and 3.2). Run BEFORE deploying the redirects. Rollback: blog-structure.down.sql.
begin;
update public.blog_posts set slug = 'managing-30-clients-spreadsheets-vs-practice-workflow' where id = '3e15311d-4cb7-44a3-87cd-e510c19cb861' and slug = 'managing30clientswithspreadsheetsvsacentralisedpracticeworkflowwhatch';
update public.blog_posts set slug = 'accounting-software-vs-practice-management-ca-firms' where id = '3c5ae25f-f7a7-46f4-b019-95d970b4e4f2' and slug = 'mythvsfactaccountingsoftwaredoesnotmanageyourentirecapractice';
update public.blog_posts set slug = 'traceable-mis-reports-ca-firms' where id = '3103379f-7201-4637-bd94-8938027cfcb6' and slug = 'howcafirmscancreatemisreportsthateverynumbercanbetracedbacktoits';
update public.blog_posts set slug = 'zoho-books-bank-statement-reconciliation' where id = 'ab8db122-0269-4187-9212-5a2848ac5d2c' and slug = 'zohobooksstatementreconciliationsoftware';
update public.blog_posts set slug = 'tally-bank-statement-import-automation' where id = '63cfa5e7-0e6f-4602-8ca5-c085b06c117f' and slug = 'tallybankstatementimportautomationwhatcafirmsshouldknow';
update public.blog_posts set slug = 'ai-bank-statement-analyzer-ca-firms' where id = '7c854b22-cf0b-4331-8fb8-ffc6bf2966e7' and slug = 'aibankstatementanalyzerforcafirms';
update public.blog_posts set slug = 'junior-accountants-judgement-not-matching' where id = '204494ad-6312-4c55-85a4-42416325ee3a' and slug = 'junioraccountantsshouldlearnjudgementnotspendyearsasmatchingmachines';
update public.blog_posts set slug = 'keep-tally-zoho-books-fix-the-work-around-them' where id = '66638cc3-033c-42b2-a1ea-84df709dfde0' and slug = 'dontreplacetallyorzohobooksfixtheworkhappeningaroundthem';
update public.blog_posts set status = 'archived', archived_at = now() where id = '474a4a92-1e3d-49cb-a8ce-8554d37a09c6' and status = 'published'; -- chatgptforaccountingvsfynhelpwhatindiancafirmsactuallyneed
update public.blog_posts set status = 'archived', archived_at = now() where id = 'bdd778a8-0d3c-4458-8592-f1f87cfc96d1' and status = 'published'; -- automatedbankreconciliationforaccountantsinindia
update public.blog_posts set status = 'archived', archived_at = now() where id = 'a4098286-b0d4-4af4-ba6b-2c195f3701fa' and status = 'published'; -- 5reasonsbankreconciliationtakeslongerthanexpected
update public.blog_posts set status = 'archived', archived_at = now() where id = '0ca95621-c6c8-4663-9bc1-119d288eda55' and status = 'published'; -- mythvsfactbankreconciliationismorethanmatchingtwotransactions
update public.blog_posts set status = 'archived', archived_at = now() where id = 'f53827ab-c424-43cb-82e1-d34aa0d39f23' and status = 'published'; -- everymonthendyourcateamlosesdaystoreconciliation
update public.blog_posts set status = 'archived', archived_at = now() where id = 'd57b8acd-9422-404f-897c-44cd1522299c' and status = 'published'; -- 5reasonsyourcateamkeepschasingclientsfordocuments
update public.blog_posts set status = 'archived', archived_at = now() where id = '66beafe8-836b-47b3-ab22-944db8b3e117' and status = 'published'; -- 5operationalbottlenecksthatappearasacafirmgrows
update public.blog_posts set status = 'archived', archived_at = now() where id = '7c93c4a6-0a7a-40e9-803e-e243d02c4293' and status = 'published'; -- mythvsfacthiringmorejuniorsistheonlywaytohandlemoreclientsinaca
update public.blog_posts set status = 'archived', archived_at = now() where id = 'cf9470c3-aa08-4fde-a7db-a55fb620df62' and status = 'published'; -- gstmismatchesunidentifiedcreditsandmissinginvoicesstoplettingexceptions
update public.blog_posts set status = 'archived', archived_at = now() where id = '6fe43ae3-cdbf-4236-ab3e-8aed31858e17' and status = 'published'; -- traditionalcafirmworkflowvsaconnecteddigitalworkflowwhatchangeswheny
update public.blog_posts set status = 'archived', archived_at = now() where id = '330080ed-f4ea-4bac-8abf-fee5c4384ceb' and status = 'published'; -- manualmonthendworkvsaconnectedcloseprocesshowcafirmscanimprovetheir
update public.blog_posts set status = 'archived', archived_at = now() where id = 'ffb7cf13-c9cd-435e-b7da-77875a1666a9' and status = 'published'; -- manual-invoicing-despite-digital-adoption-india
update public.blog_posts set og_image = null where id = '7c854b22-cf0b-4331-8fb8-ffc6bf2966e7'; -- aibankstatementanalyzerforcafirms
update public.blog_posts set og_image = null where id = 'bdd778a8-0d3c-4458-8592-f1f87cfc96d1'; -- automatedbankreconciliationforaccountantsinindia
commit;
