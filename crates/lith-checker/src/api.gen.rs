// AUTO-GENERATED from tools/wire/checker-gen.mjs and api.txt; do not edit.
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn parent(n: u32) -> u32 { let n: P<Node> = p(n); n.parent().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn kind(n: u32) -> u32 { let n: P<Node> = p(n); n.kind().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn node_flags(n: u32) -> u32 { let n: P<Node> = p(n); n.flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn pos(n: u32) -> u32 { let n: P<Node> = p(n); n.pos().source_offset().unwrap_or(0).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn end(n: u32) -> u32 { let n: P<Node> = p(n); n.end().source_offset().unwrap_or(0).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn node_name(n: u32) -> u32 { let n: P<Node> = p(n); n.name().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn expression(n: u32) -> u32 { let n: P<Node> = p(n); n.expression().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn initializer(n: u32) -> u32 { let n: P<Node> = p(n); n.initializer().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_node(n: u32) -> u32 { let n: P<Node> = p(n); n.type_node().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn body(n: u32) -> u32 { let n: P<Node> = p(n); n.body().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn node_symbol(n: u32) -> u32 { let n: P<Node> = p(n); n.symbol().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn left(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binary_expression().left().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn right(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binary_expression().right().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn operator_token(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binary_expression().operator_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn operator(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binary_expression().operator_token().kind().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn postfix_token(n: u32) -> u32 { let n: P<Node> = p(n); n.postfix_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn exclamation_token(n: u32) -> u32 { let n: P<Node> = p(n); n.as_variable_declaration().exclamation_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn asterisk_of_yield(n: u32) -> u32 { let n: P<Node> = p(n); n.as_yield_expression().asterisk_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn shorthand_default(n: u32) -> u32 { let n: P<Node> = p(n); n.as_shorthand_property_assignment().object_assignment_initializer().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_name(n: u32) -> u32 { let n: P<Node> = p(n); n.as_type_reference_node().type_name().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn mapped_parameter(n: u32) -> u32 { let n: P<Node> = p(n); n.as_mapped_type_node().type_parameter().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn constraint_node(n: u32) -> u32 { let n: P<Node> = p(n); n.as_type_parameter_declaration().constraint().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn argument_expression(n: u32) -> u32 { let n: P<Node> = p(n); n.as_element_access_expression().argument_expression().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn condition(n: u32) -> u32 { let n: P<Node> = p(n); n.as_conditional_expression().condition().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn when_true(n: u32) -> u32 { let n: P<Node> = p(n); n.as_conditional_expression().when_true().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn when_false(n: u32) -> u32 { let n: P<Node> = p(n); n.as_conditional_expression().when_false().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn await_modifier(n: u32) -> u32 { let n: P<Node> = p(n); n.as_for_in_or_of_statement().await_modifier().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn for_initializer(n: u32) -> u32 { let n: P<Node> = p(n); loop_initializer(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn export_module(n: u32) -> u32 { let n: P<Node> = p(n); n.as_export_declaration().module_specifier().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn export_clause(n: u32) -> u32 { let n: P<Node> = p(n); n.as_export_declaration().export_clause().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn export_type_only(n: u32) -> u32 { let n: P<Node> = p(n); n.as_export_declaration().is_type_only().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn export_specifier_type_only(n: u32) -> u32 { let n: P<Node> = p(n); n.as_export_specifier().is_type_only().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn binding_key(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binding_element().property_name().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn binding_rest(n: u32) -> u32 { let n: P<Node> = p(n); n.as_binding_element().dot_dot_dot_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn prefix_operator(n: u32) -> u32 { let n: P<Node> = p(n); n.as_prefix_unary_expression().operator().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn prefix_operand(n: u32) -> u32 { let n: P<Node> = p(n); n.as_prefix_unary_expression().operand().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn tag(n: u32) -> u32 { let n: P<Node> = p(n); n.as_tagged_template_expression().tag().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn heritage_token(n: u32) -> u32 { let n: P<Node> = p(n); n.as_heritage_clause().token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn case_block(n: u32) -> u32 { let n: P<Node> = p(n); n.as_switch_statement().case_block().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn meta_keyword(n: u32) -> u32 { let n: P<Node> = p(n); n.as_meta_property().keyword_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn declaration_list(n: u32) -> u32 { let n: P<Node> = p(n); n.as_variable_statement().declaration_list().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn arguments_of_count(n: u32) -> u32 { let n: P<Node> = p(n); n.arguments().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn arguments_of_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.arguments()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_arguments_count(n: u32) -> u32 { let n: P<Node> = p(n); n.type_arguments().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_arguments_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.type_arguments()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_parameters_count(n: u32) -> u32 { let n: P<Node> = p(n); n.type_parameters().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_parameters_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.type_parameters()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn parameters_count(n: u32) -> u32 { let n: P<Node> = p(n); n.parameters().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn parameters_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.parameters()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn properties_count(n: u32) -> u32 { let n: P<Node> = p(n); n.properties().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn properties_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.properties()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn elements_count(n: u32) -> u32 { let n: P<Node> = p(n); n.elements().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn elements_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.elements()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn statements_count(n: u32) -> u32 { let n: P<Node> = p(n); n.statements().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn statements_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.statements()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn clauses_count(n: u32) -> u32 { let n: P<Node> = p(n); n.as_case_block().clauses().nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn clauses_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.as_case_block().clauses().nodes()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn heritage_types_count(n: u32) -> u32 { let n: P<Node> = p(n); n.as_heritage_clause().types().nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn heritage_types_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.as_heritage_clause().types().nodes()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn template_spans_count(n: u32) -> u32 { let n: P<Node> = p(n); n.as_template_expression().template_spans().nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn template_spans_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.as_template_expression().template_spans().nodes()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn declarations_of_count(n: u32) -> u32 { let n: P<Node> = p(n); n.as_variable_declaration_list().declarations().nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn declarations_of_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.as_variable_declaration_list().declarations().nodes()[i as usize]) }
#[lith::export] pub fn text(n: u32) -> String { let n: P<Node> = p(n); n.text().to_string() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn file_of(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_source_file_of_node(Some(n)).map(|f| f.as_node()).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_expression(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_expression(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_parameter_property(n: u32, parent: u32) -> u32 { let n: P<Node> = p(n); let parent: P<Node> = p(parent); ast::is_parameter_property_declaration(n, parent).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn has_modifier(n: u32, flags: u32) -> u32 { let n: P<Node> = p(n); ast::has_syntactic_modifier(n, ModifierFlags::from_bits_retain(flags)).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn has_static_modifier(n: u32) -> u32 { let n: P<Node> = p(n); ast::has_static_modifier(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_function_like(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_function_like(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn heritage_clause(n: u32, token: u32) -> u32 { let n: P<Node> = p(n); ast::get_heritage_clause(n, kind_of(token)).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn extends_element(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_class_extends_heritage_element(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_part_of_type_node(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_part_of_type_node(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_part_of_type_query(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_part_of_type_query(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn combined_node_flags(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_combined_node_flags(n).bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_type_only_import(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_type_only_import_declaration(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn assignment_target(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_assignment_target(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_assignment_target(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_assignment_target(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_write_access(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_write_access(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_optional_chain(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_optional_chain(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn this_container(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_this_container(n, false, false).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn token_pos(n: u32, file: u32) -> u32 { let n: P<Node> = p(n); let file: P<Node> = p(file); tsrs_scanner::get_token_pos_of_node(n, file.as_source_file_p(), false).word() }
#[lith::export] pub fn file_name(file: u32) -> String { let file: P<Node> = p(file); file.as_source_file().file_name().to_string() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_declaration_file(file: u32) -> u32 { let file: P<Node> = p(file); file.as_source_file().is_declaration_file().word() }
#[lith::export] pub fn symbol_name(s: u32) -> String { let s: P<Symbol> = p(s); s.name().to_string() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn symbol_flags(s: u32) -> u32 { let s: P<Symbol> = p(s); s.flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn value_declaration(s: u32) -> u32 { let s: P<Symbol> = p(s); s.value_declaration().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn declarations_count(s: u32) -> u32 { let s: P<Symbol> = p(s); s.declarations().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn declarations_at(s: u32, i: u32) -> u32 { let s: P<Symbol> = p(s); h(s.declarations()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_flags(t: u32) -> u32 { let t: P<Type> = p(t); t.flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn object_flags(t: u32) -> u32 { let t: P<Type> = p(t); t.object_flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_target(t: u32) -> u32 { let t: P<Type> = p(t); t.target().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_symbol(t: u32) -> u32 { let t: P<Type> = p(t); t.symbol().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_members_count(t: u32) -> u32 { let t: P<Type> = p(t); t.types().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn type_members_at(t: u32, i: u32) -> u32 { let t: P<Type> = p(t); h(t.types()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn tuple_element_count(t: u32) -> u32 { let t: P<Type> = p(t); t.lith_tuple_elements().len().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn tuple_element_flags(t: u32, i: u32) -> u32 { let t: P<Type> = p(t); t.lith_tuple_elements()[i as usize].tuple_element_flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_tuple(t: u32) -> u32 { let t: P<Type> = p(t); is_tuple_type_exported(t).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_this_type(t: u32) -> u32 { let t: P<Type> = p(t); lith_is_this_type(t).word() }
#[lith::export] pub fn literal_text(t: u32) -> String { let t: P<Type> = p(t); literal_value(t).to_string() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn index_key_type(i: u32) -> u32 { let i: P<IndexInfo> = p(i); i.key_type().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn index_value_type(i: u32) -> u32 { let i: P<IndexInfo> = p(i); i.value_type().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn index_is_readonly(i: u32) -> u32 { let i: P<IndexInfo> = p(i); i.is_readonly().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_parameters_count(s: u32) -> u32 { let s: P<Signature> = p(s); s.parameters().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_parameters_at(s: u32, i: u32) -> u32 { let s: P<Signature> = p(s); h(s.parameters()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn has_rest_parameter(s: u32) -> u32 { let s: P<Signature> = p(s); s.has_rest_parameter().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn min_argument_count(s: u32) -> u32 { let s: P<Signature> = p(s); s.min_argument_count().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn this_parameter(s: u32) -> u32 { let s: P<Signature> = p(s); s.this_parameter().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_declaration(s: u32) -> u32 { let s: P<Signature> = p(s); s.declaration().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_flags(s: u32) -> u32 { let s: P<Signature> = p(s); s.flags().bits().word() }
#[lith::export] #[lith::fast] pub fn type_at(x: f64, n: u32) -> u32 { let n: P<Node> = p(n); known_type(x, n).word() }
#[lith::export] #[lith::fast] pub fn type_from_node(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_type_from_type_node_exported(n).word() }
#[lith::export] #[lith::fast] pub fn contextual_type(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_contextual_type_exported(n, ContextFlags::None).word() }
#[lith::export] #[lith::fast] pub fn symbol_at(x: f64, n: u32) -> u32 { let n: P<Node> = p(n); known_symbol(x, n).word() }
#[lith::export] #[lith::fast] pub fn shorthand_value(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_shorthand_assignment_value_symbol(Some(n)).word() }
#[lith::export] #[lith::fast] pub fn symbol_of_declaration(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_symbol_of_declaration_exported(n).word() }
#[lith::export] #[lith::fast] pub fn aliased(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_aliased_symbol(s).word() }
#[lith::export] #[lith::fast] pub fn type_of_symbol(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_type_of_symbol(s).word() }
#[lith::export] #[lith::fast] pub fn export_local_target(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_export_specifier_local_target_symbol(n).word() }
#[lith::export] #[lith::fast] pub fn is_readonly_symbol(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.is_readonly_symbol_exported(s).word() }
#[lith::export] #[lith::fast] pub fn resolved_signature(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_resolved_signature_exported(n).word() }
#[lith::export] #[lith::fast] pub fn return_type(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Signature> = p(s); c.get_return_type_of_signature(s).word() }
#[lith::export] #[lith::fast] pub fn signature_count(x: f64, t: u32, kind: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_signatures_of_type_exported(t, signature_kind(kind)).len().word() }
#[lith::export] #[lith::fast] pub fn signatures_of(x: f64, t: u32, kind: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.get_signatures_of_type_exported(t, signature_kind(kind)); out(x, l) }
#[lith::export] #[lith::fast] pub fn has_signatures(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.type_has_call_or_construct_signatures_exported(t).word() }
#[lith::export] #[lith::fast] pub fn properties_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.get_properties_of_type_exported(t); out(x, l) }
#[lith::export] pub fn property_of(x: f64, t: u32, name: &str) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_property_of_type(t, name).word() }
#[lith::export] #[lith::fast] pub fn index_infos_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.get_index_infos_of_type_exported(t); out(x, l) }
#[lith::export] #[lith::fast] pub fn index_type_of(x: f64, t: u32, key: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let key: P<Type> = p(key); c.get_index_type_of_type(t, key).word() }
#[lith::export] #[lith::fast] pub fn type_arguments_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.get_type_arguments(t); out(x, l) }
#[lith::export] #[lith::fast] pub fn base_types_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.get_base_types(t); out(x, l) }
#[lith::export] #[lith::fast] pub fn exports_of(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); let l = c.get_exports_of_module_exported(s); out(x, l) }
#[lith::export] #[lith::fast] pub fn base_constraint(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_base_constraint_of_type_exported(t).word() }
#[lith::export] #[lith::fast] pub fn apparent_type(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_apparent_type_exported(t).word() }
#[lith::export] #[lith::fast] pub fn reduced_type(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_reduced_type_exported(t).word() }
#[lith::export] #[lith::fast] pub fn non_nullable(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_non_nullable_type(t).word() }
#[lith::export] #[lith::fast] pub fn base_of_literal(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_base_type_of_literal_type(t).word() }
#[lith::export] #[lith::fast] pub fn is_assignable(x: f64, source: u32, target: u32) -> u32 { let c = cx(x); let source: P<Type> = p(source); let target: P<Type> = p(target); c.is_type_assignable_to(source, target).word() }
#[lith::export] #[lith::fast] pub fn is_array_type(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.is_array_type_exported(t).word() }
#[lith::export] #[lith::fast] pub fn string_type(x: f64) -> u32 { let c = cx(x); c.get_string_type().word() }
#[lith::export] #[lith::fast] pub fn number_type(x: f64) -> u32 { let c = cx(x); c.get_number_type().word() }
#[lith::export] #[lith::fast] pub fn boolean_type(x: f64) -> u32 { let c = cx(x); c.get_boolean_type().word() }
#[lith::export] #[lith::fast] pub fn bigint_type(x: f64) -> u32 { let c = cx(x); c.get_big_int_type().word() }
#[lith::export] #[lith::fast] pub fn undefined_type(x: f64) -> u32 { let c = cx(x); c.get_undefined_type().word() }
#[lith::export] pub fn type_text(x: f64, t: u32) -> String { let c = cx(x); let t: P<Type> = p(t); c.type_to_string_exported(t).to_string() }
#[lith::export] pub fn symbol_text(x: f64, s: u32) -> String { let c = cx(x); let s: P<Symbol> = p(s); c.symbol_to_string_exported(s).to_string() }
#[lith::export] #[lith::fast] pub fn assigned_type(x: f64, target: u32) -> u32 { let c = cx(x); let target: P<Node> = p(target); c.lith_assigned_type(target).word() }
#[lith::export] #[lith::fast] pub fn erased_signature(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Signature> = p(s); c.lith_erased_signature(s).word() }
#[lith::export] #[lith::fast] pub fn same_class(x: f64, a: u32, b: u32) -> u32 { let c = cx(x); let a: P<Symbol> = p(a); let b: P<Symbol> = p(b); c.lith_same_class(Some(a), Some(b)).word() }
#[lith::export] #[lith::fast] pub fn immediate_aliased(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_immediate_aliased_symbol_exported(s).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn import_module(n: u32) -> u32 { let n: P<Node> = p(n); module_specifier(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn specifier_key(n: u32) -> u32 { let n: P<Node> = p(n); property_name_or_name(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn members_count(n: u32) -> u32 { let n: P<Node> = p(n); n.members().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn members_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.members()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn modifiers_count(n: u32) -> u32 { let n: P<Node> = p(n); n.modifier_nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn modifiers_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.modifier_nodes()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn modifier_flags(n: u32) -> u32 { let n: P<Node> = p(n); n.modifier_flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn question_token(n: u32) -> u32 { let n: P<Node> = p(n); n.question_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_entity_name(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_entity_name_expression(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn symbol_parent(s: u32) -> u32 { let s: P<Symbol> = p(s); s.parent().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn tuple_label(t: u32, i: u32) -> u32 { let t: P<Type> = p(t); t.lith_tuple_elements()[i as usize].labeled_declaration().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_readonly_tuple(t: u32) -> u32 { let t: P<Type> = p(t); t.lith_tuple_is_readonly().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn access_object(t: u32) -> u32 { let t: P<Type> = p(t); t.as_indexed_access_type().object_type().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn access_key(t: u32) -> u32 { let t: P<Type> = p(t); t.as_indexed_access_type().index_type().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn owner_type_parameters_count(t: u32) -> u32 { let t: P<Type> = p(t); t.as_interface_type().type_parameters().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn owner_type_parameters_at(t: u32, i: u32) -> u32 { let t: P<Type> = p(t); h(t.as_interface_type().type_parameters()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_type_parameters_count(s: u32) -> u32 { let s: P<Signature> = p(s); s.type_parameters().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_type_parameters_at(s: u32, i: u32) -> u32 { let s: P<Signature> = p(s); h(s.type_parameters()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn signature_target(s: u32) -> u32 { let s: P<Signature> = p(s); s.target().word() }
#[lith::export] #[lith::fast] pub fn declared_type(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_declared_type_of_symbol(s).word() }
#[lith::export] #[lith::fast] pub fn export_symbol(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_export_symbol_of_symbol(s).word() }
#[lith::export] #[lith::fast] pub fn signature_of(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.get_signature_from_declaration(n).word() }
#[lith::export] #[lith::fast] pub fn written_return_type(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Signature> = p(s); c.lith_return_type_of_signature(s).word() }
#[lith::export] #[lith::fast] pub fn constraint_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_constraint_of_type_parameter(t).word() }
#[lith::export] #[lith::fast] pub fn default_of(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_default_from_type_parameter(t).word() }
#[lith::export] #[lith::fast] pub fn awaited_operand(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.lith_awaited_operand(t).word() }
#[lith::export] #[lith::fast] pub fn no_infer_operand(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.lith_no_infer_operand(t).word() }
#[lith::export] #[lith::fast] pub fn deferred_of_this(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.lith_deferred_of_this(t).word() }
#[lith::export] #[lith::fast] pub fn is_generic_mapped(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.is_generic_mapped_type(t).word() }
#[lith::export] #[lith::fast] pub fn inherited_types(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); let l = c.lith_base_types(t); out(x, l) }
#[lith::export] #[lith::fast] pub fn flow_storage_type(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.lith_flow_storage_type(s).word() }
#[lith::export] #[lith::fast] pub fn place_type(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.lith_stored_type(n).word() }
#[lith::export] #[lith::fast] pub fn read_symbol(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.lith_read_symbol(n).word() }
#[lith::export] pub fn member_type_of(x: f64, t: u32, key: &str) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.lith_member_type(t, key).word() }
#[lith::export] #[lith::fast] pub fn union_of(x: f64, a: u32, b: u32) -> u32 { let c = cx(x); let a: P<Type> = p(a); let b: P<Type> = p(b); c.lith_union(&[a, b]).word() }
#[lith::export] #[lith::fast] pub fn awaited_type(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); c.get_awaited_type(t).word() }
#[lith::export] #[lith::fast] pub fn is_undefined_symbol(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.is_undefined_symbol(s).word() }
#[lith::export] #[lith::fast] pub fn is_unassigned_let(x: f64, d: u32) -> u32 { let c = cx(x); let d: P<Node> = p(d); c.lith_unassigned_let(d).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_write_only(n: u32) -> u32 { let n: P<Node> = p(n); lith_is_write_only_reference(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_outermost_chain(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_outermost_optional_chain(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn flow_of(n: u32) -> u32 { let n: P<Node> = p(n); n.flow_node().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn flow_flags(f: u32) -> u32 { let f: P<FlowNode> = p(f); f.flags().bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn flow_node(f: u32) -> u32 { let f: P<FlowNode> = p(f); f.node().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn flow_antecedent(f: u32) -> u32 { let f: P<FlowNode> = p(f); single_antecedent(f).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn question_dot(n: u32) -> u32 { let n: P<Node> = p(n); n.question_dot_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn template_head(n: u32) -> u32 { let n: P<Node> = p(n); n.as_template_expression().head().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn span_literal(n: u32) -> u32 { let n: P<Node> = p(n); n.as_template_span().literal().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_invalid_escape(n: u32) -> u32 { let n: P<Node> = p(n); template_part(n).1.word() }
#[lith::export] pub fn raw_text(n: u32) -> String { let n: P<Node> = p(n); template_part(n).0.to_string() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn template_of(n: u32) -> u32 { let n: P<Node> = p(n); n.as_tagged_template_expression().template().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn containing_class(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_containing_class(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn function_flags(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_function_flags(Some(n)).bits().word() }
#[lith::export] #[lith::fast] pub fn for_of_element_type(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.lith_for_of_element_type(n).word() }
#[lith::export] #[lith::fast] pub fn export_expression_type(x: f64, n: u32) -> u32 { let c = cx(x); let n: P<Node> = p(n); c.lith_export_expression_type(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn rest_token(n: u32) -> u32 { let n: P<Node> = p(n); n.as_parameter_declaration().dot_dot_dot_token().word() }
#[lith::export] pub fn local_symbol(n: u32, name: &str) -> u32 { let n: P<Node> = p(n); n.locals().and_then(|t| t.lookup(name)).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn then_statement(n: u32) -> u32 { let n: P<Node> = p(n); n.as_if_statement().then_statement().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn else_statement(n: u32) -> u32 { let n: P<Node> = p(n); n.as_if_statement().else_statement().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn statement_of(n: u32) -> u32 { let n: P<Node> = p(n); n.statement().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn for_condition(n: u32) -> u32 { let n: P<Node> = p(n); n.as_for_statement().condition().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn for_incrementor(n: u32) -> u32 { let n: P<Node> = p(n); n.as_for_statement().incrementor().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn label_of(n: u32) -> u32 { let n: P<Node> = p(n); n.label().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn try_block(n: u32) -> u32 { let n: P<Node> = p(n); n.as_try_statement().try_block().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn catch_clause(n: u32) -> u32 { let n: P<Node> = p(n); n.as_try_statement().catch_clause().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn finally_block(n: u32) -> u32 { let n: P<Node> = p(n); n.as_try_statement().finally_block().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn variable_of(n: u32) -> u32 { let n: P<Node> = p(n); n.as_catch_clause().variable_declaration().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn block_of(n: u32) -> u32 { let n: P<Node> = p(n); n.as_catch_clause().block().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn static_block(n: u32) -> u32 { let n: P<Node> = p(n); n.as_class_static_block_declaration().body().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_export_equals(n: u32) -> u32 { let n: P<Node> = p(n); n.as_export_assignment().is_export_equals().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn import_clause(n: u32) -> u32 { let n: P<Node> = p(n); n.import_clause().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn named_bindings(n: u32) -> u32 { let n: P<Node> = p(n); n.as_import_clause().named_bindings().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_super_call(n: u32) -> u32 { let n: P<Node> = p(n); super_call(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn jsx_opening(n: u32) -> u32 { let n: P<Node> = p(n); n.as_jsx_element().opening_element().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn jsx_tag(n: u32) -> u32 { let n: P<Node> = p(n); n.tag_name().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn jsx_attributes(n: u32) -> u32 { let n: P<Node> = p(n); n.attributes().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn rest_of_jsx(n: u32) -> u32 { let n: P<Node> = p(n); n.as_jsx_expression().dot_dot_dot_token().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn jsx_children_count(n: u32) -> u32 { let n: P<Node> = p(n); n.children().nodes().len() as u32 }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn jsx_children_at(n: u32, i: u32) -> u32 { let n: P<Node> = p(n); h(n.children().nodes()[i as usize]) }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_declaration(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_declaration(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_declaration_name(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_declaration_name(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_class_element(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_class_element(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_function_declaration_like(n: u32) -> u32 { let n: P<Node> = p(n); ast::is_function_like_declaration(n).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn combined_modifier_flags(n: u32) -> u32 { let n: P<Node> = p(n); ast::get_combined_modifier_flags(n).bits().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn import_type_argument(n: u32) -> u32 { let n: P<Node> = p(n); n.as_import_type_node().argument().word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn alias_symbol(t: u32) -> u32 { let t: P<Type> = p(t); t.alias().and_then(|a| a.symbol()).word() }
#[lith::export] #[lith::fast] #[lith::inlinable] pub fn is_instantiated(t: u32) -> u32 { let t: P<Type> = p(t); t.lith_is_instantiated().word() }
#[lith::export] #[lith::fast] pub fn is_type_only_alias(x: f64, s: u32) -> u32 { let c = cx(x); let s: P<Symbol> = p(s); c.get_type_only_alias_declaration(s).is_some().word() }
#[lith::export] #[lith::fast] pub fn with_undefined(x: f64, t: u32) -> u32 { let c = cx(x); let t: P<Type> = p(t); { let u = c.get_undefined_type(); c.get_union_type_exported(&[t, u]) }.word() }
