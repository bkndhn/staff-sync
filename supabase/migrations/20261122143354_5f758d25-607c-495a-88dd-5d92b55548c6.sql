CREATE TABLE public.staff_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  staff_name text,
  location text,
  doc_type text NOT NULL,
  doc_number text,
  expiry_date date NOT NULL,
  notes text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.staff_documents TO service_role;
ALTER TABLE public.staff_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY "service role only" ON public.staff_documents FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE INDEX staff_documents_expiry_idx ON public.staff_documents(tenant_id, expiry_date);
CREATE TRIGGER staff_documents_tenant BEFORE INSERT ON public.staff_documents FOR EACH ROW EXECUTE FUNCTION public.stamp_tenant_id();
CREATE TRIGGER staff_documents_updated BEFORE UPDATE ON public.staff_documents FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();